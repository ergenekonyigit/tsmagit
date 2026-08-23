// New-generation TUI: screen-based renderer + view stack + section tree +
// transient popups + per-repo process log ([MAP:process]).
// This module wires the magit menu map, the status view and the git layer
// together into the interactive application (port of magit-mode).
import * as readline from 'readline';
import { Screen } from './screen';
import { MagitBuffer } from './bufferModel';
import { Section, Row, enclosingSectionOfType,
  movePreviousSection, moveNextSection, movePreviousSibling, moveNextSibling, moveToParent,
  cycleSectionVisibility, cycleDiffVisibility, cycleGlobalVisibility,
  showLevelAround, showLevelAll, sectionLevel, describeSectionBriefly,
  lookupSectionKey, defineSectionKeymap } from './section';
import { parseKeySequence, keyId } from '../util/keys';
import { TransientEngine } from '../transient/engine';
import { buildDispatch, TransientEnv } from '../transient/menus';
import { internalMagitStatus } from '../git/status';
import { MagitRepository, ChangeStatus, Commit, RefType } from '../git/models';
import { buildStatusSections, STATUS_SECTION_HOOKS } from '../buffers/statusView';
import { GitContext } from '../commands/context';
import {
  stageFile, unstageFile, stageAll as stageAllOp, unstageAll as unstageAllOp,
  discardFile, stageHunk, unstageHunk, discardHunk, patchForHunk, patchForChange,
} from '../commands/apply';
import { runCommit, extendCommit, instantFixup, instantSquash } from '../commands/commit';
import * as branchCmds from '../commands/branch';
import * as seqCmds from '../commands/sequence';
import { ViewStack, bufferName, ViewSpec } from './views';
import { setShowChildCount } from './bufferModel';
import { ProcessLog, spawnLogged, scanErrorSummary, shouldLogInvocation,
  buildProcessSections, entryHeading, exitFace, relativeCwd, ProcessEntry } from '../git/processLog';
import { setOnGitRun } from '../git/runner';
import { defaultConfirmConfig, ConfirmConfig, ConfirmRequest, confirmAction } from './confirm';
import { CompletingReadOpts, CompletionState, initCompletion, completionKey, renderCompletion } from './completion';

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const ALT_SCREEN = '\x1b[?1049h';
const NORMAL_SCREEN = '\x1b[?1049l';

type OverlayState =
  | { kind: 'menu'; lines: string[] }
  | { kind: 'prompt'; prompt: string; buffer: string }
  | { kind: 'confirm'; prompt: string }
  | { kind: 'typed'; prompt: string; buffer: string }
  | { kind: 'completion'; opts: CompletingReadOpts; state: CompletionState };

export class TuiApp {
  screen!: Screen;
  repo!: MagitRepository;
  views: ViewStack;
  ctx: GitContext;
  running = true;
  statusMessage = '';
  overlay: OverlayState | undefined;
  transient: TransientEngine;
  processLog = new ProcessLog();
  confirmConfig: ConfirmConfig = defaultConfirmConfig();
  suppressProcessHint = false;
  gitDebug = false;
  variables = new Map<string, string>();
  private rl: readline.Interface;
  private keyQueue: Array<((ev: string) => void)> = [];
  private rawBuffer: string[] = [];
  /** Pending C-u presses (C-u q / C-u C-u q stack semantics). */
  prefixCus = 0;
  private processIndicator?: { text: string; failed: boolean };
  /** Async kill bookkeeping for two-stage k on process entries. */
  private killedChildren = new Map<number, { child?: import('child_process').ChildProcess; sigint: boolean }>();

  constructor(public repoRoot: string) {
    this.ctx = new GitContext(repoRoot);
    this.rl = readline.createInterface({ input: process.stdin, terminal: false });
    this.rl.close(); // we read stdin manually
    const statusBuffer = new MagitBuffer({ name: 'status', title: 'Magit' }, '*magit*');
    statusBuffer.repoRoot = repoRoot;
    this.views = new ViewStack(statusBuffer);
    this.transient = new TransientEngine(() => buildDispatch(this.transientEnv()), {
      execute: (cmd, args) => this.execCommand(cmd, args),
      readInput: async (prompt, def) => this.prompt(prompt, def),
      exit: () => { this.overlay = undefined; },
      refresh: () => this.refresh(),
    });
    this.loadConfigKnobs();
    this.wireInvocationLogging();
    this.registerSectionKeymaps();
  }

  /** Per-type section keymaps (magit-TYPE-section-map analog). */
  private registerSectionKeymaps(): void {
    defineSectionKeymap('process', {
      k: () => void this.killProcessAtPoint(),
    });
    defineSectionKeymap('stashes', {
      RET: ({ row }) => {
        const st = row.value as { index?: number } | undefined;
        if (st && typeof st.index === 'number') {
          this.showTextBuffer(`stash@{${st.index}}`, this.ctx.run(['stash', 'show', '-p', `stash@{${st.index}}`]).stdout);
        }
      },
    });
  }

  get buffer(): MagitBuffer { return this.views.current(); }

  private loadConfigKnobs(): void {
    const noConfirmList = this.ctx.config('tsmagit.no-confirm');
    const slowConfirmList = this.ctx.config('tsmagit.slow-confirm');
    if (noConfirmList !== undefined) {
      this.confirmConfig.noConfirm = new Set(noConfirmList.split(',').map(s => s.trim()).filter(Boolean));
      if (this.confirmConfig.noConfirm.has('t')) this.confirmConfig.noConfirm.add('*');
    }
    if (slowConfirmList !== undefined) {
      this.confirmConfig.slowConfirm = new Set(slowConfirmList.split(',').map(s => s.trim()).filter(Boolean));
    }
    const hint = this.ctx.config('tsmagit.suppress-process-hint');
    this.suppressProcessHint = hint === 't' || hint === 'true' || hint === '1';
    const exe = this.ctx.config('tsmagit.git-executable');
    if (exe) this.ctx.executable = exe;
    const logMax = Number(this.ctx.config('tsmagit.process-log-max'));
    if (Number.isFinite(logMax) && logMax > 0) this.processLog.max = Math.floor(logMax);
    const childCounts = this.ctx.config('tsmagit.section-show-child-count');
    setShowChildCount(childCounts === 't' || childCounts === 'true' || childCounts === '1');
  }

  private wireInvocationLogging(): void {
    const record = (program: 'git' | 'shell', args: string[], code: number, stdout: string, stderr: string) => {
      if (!shouldLogInvocation(program, args)) return;
      const entry = this.processLog.begin(program, args, undefined);
      entry.output = [...stdout.split('\n'), ...stderr.split('\n')];
      if (entry.output[entry.output.length - 1] === '') entry.output.pop();
      this.processLog.finish(entry, code);
      if (this.gitDebug && code !== 0 && stderr) entry.stderrOnly = true;
      if (this.buffer.mode.name === 'process') { this.rebuildView(this.buffer); this.drawCurrent(); }
    };
    this.ctx.invocationObserver = (rec) => record('git', rec.args, rec.code, rec.stdout, rec.stderr);
    setOnGitRun(rec => record('git', rec.args, rec.code, rec.stdout, rec.stderr));
  }

  transientEnv(): TransientEnv {
    return {
      currentBranch: this.repo?.HEAD?.name,
      currentRemote: this.repo?.remotes[0]?.name,
      mergeInProgress: !!this.repo?.mergeInProgress,
      rebaseInProgress: !!this.repo?.rebaseInProgress,
      sequencerInProgress: !!(this.repo?.cherryPickingState || this.repo?.revertingState),
      amInProgress: false,
      bisectInProgress: !!this.repo?.bisectState,
      pullOrFetch: this.ctx.config('tsmagit.pull-or-fetch') === 't',
    };
  }

  // ---------- input ----------
  private async nextKey(): Promise<string> {
    return new Promise(resolve => {
      const waiter = (id: string) => resolve(id);
      this.keyQueue.push(waiter);
      this.pumpStdin();
    });
  }

  private stdinAttached = false;
  private pumpStdin(): void {
    if (this.stdinAttached) return;
    this.stdinAttached = true;
    process.stdin.resume(); // readline.close() pauses stdin; undo that
    process.stdin.on('data', chunk => {
      const events = parseKeySequence(chunk.toString());
      for (const ev of events) {
        const waiter = this.keyQueue.shift();
        if (waiter) waiter(keyId(ev));
        else this.rawBuffer.push(keyId(ev));
      }
    });
  }

  takeKey(): Promise<string> {
    const queued = this.rawBuffer.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise(resolve => {
      this.keyQueue.push(resolve);
      this.pumpStdin();
    });
  }

  // ---------- lifecycle ----------
  resize(): void {
    this.screen?.resize(process.stdout.columns ?? 80, process.stdout.rows ?? 24);
    this.draw();
  }

  async refresh(): Promise<void> {
    try {
      this.repo = await internalMagitStatus(this.repoRoot);
      this.rebuildStatusBuffer();
    } catch (e) {
      this.statusMessage = `refresh error: ${(e as Error).message}`;
    }
  }

  /** `g` refreshes the current buffer; the status hub always follows. */
  async refreshCurrentAndStatus(): Promise<void> {
    await this.refresh();
    await this.rebuildView(this.buffer);
  }

  /** `G` refresh-all: every open project view is rebuilt from git. */
  async refreshAll(): Promise<void> {
    await this.refresh();
    for (const b of [...this.views.all]) await this.rebuildView(b);
  }

  private rebuildStatusBuffer(): void {
    const built = buildStatusSections(this.repo)[0];
    const root = new Section('root');
    root.children.push(...(built?.children ?? []));
    const b = this.views.status;
    b.setRoot(root);
    if (b.cursor >= b.rows.length) b.cursor = Math.max(0, b.rows.length - 1);
  }

  /** Rebuild a secondary view from its stored kind/args (G refresh semantics). */
  async rebuildView(b: MagitBuffer): Promise<void> {
    switch (b.meta.kind) {
      case 'process':
        b.setRoot(buildProcessSections(this.processLog.entries, !this.isVisible(b)));
        return;
      case 'diff': {
        const r = this.ctx.run(b.meta.args as string[]);
        setTextLines(b, (r.stdout || '(no diff)').split('\n'), 'diff');
        return;
      }
      case 'log': {
        const r = this.ctx.run(['log', '--oneline', '--decorate', '--no-color', ...(b.meta.args as string[])]);
        setTextLines(b, r.stdout.split('\n'), 'log');
        return;
      }
      case 'refs': {
        this.fillRefsBuffer(b);
        return;
      }
      case 'status':
        this.rebuildStatusBuffer();
        return;
      default:
        return; // static text views keep their content
    }
  }

  isVisible(b: MagitBuffer): boolean { return this.buffer === b; }

  // ---------- rendering ----------
  draw(): void {
    const cols = process.stdout.columns ?? 80;
    const rows = process.stdout.rows ?? 24;
    if (!this.screen || this.screen.cols !== cols || this.screen.rows !== rows) {
      this.screen = new Screen(cols, rows);
    }
    const s = this.screen;
    s.clear();
    const buf = this.buffer;
    buf.repoRoot = buf.repoRoot || this.repoRoot;
    buf.paint(s, 0, rows - 2);
    // header line
    const title = ` ${buf.name} — tsmagit (g=refresh G=all ?=help $=process q=bury) `;
    s.writeLine(rows - 2, 0, title.slice(0, cols), { attrs: ['inverse'] });
    // footer line: echo-area message + mode-line process indicator
    let status = this.statusMessage;
    if (this.transient.active && this.transient.statusMessage) status = this.transient.statusMessage;
    if (this.prefixCus > 0) status = `${'C-u '.repeat(this.prefixCus)}-`;
    s.writeLine(rows - 1, 0, (status || '').slice(0, cols), { fg: 'bright-black' });
    if (this.processIndicator) {
      const style = this.processIndicator.failed
        ? { fg: 'red' as const, attrs: ['bold' as const] }
        : { attrs: ['bold' as const] };
      const text = this.processIndicator.text.slice(0, cols);
      s.writeLine(rows - 1, Math.max(0, cols - text.length), text, style);
    }
    // overlays
    if (this.overlay?.kind === 'completion') {
      this.drawBoxedAt(s, renderCompletion(this.overlay.state, this.overlay.opts), Math.max(0, rows - 4 - renderCompletion(this.overlay.state, this.overlay.opts).length), cols);
    }
    if (this.transient.active && (!this.overlay || this.overlay.kind !== 'completion')) {
      this.drawTransientPopup(s, rows, cols);
    }
    if (this.overlay?.kind === 'menu') {
      this.drawBoxed(s, this.overlay.lines, rows, cols);
    }
    if (this.overlay?.kind === 'prompt') {
      const line = `${this.overlay.prompt}: ${this.overlay.buffer ?? ''}_`;
      s.writeLine(rows - 1, 0, line.slice(0, cols), { attrs: ['bold'] });
    }
    if (this.overlay?.kind === 'typed') {
      const line = `${this.overlay.prompt} (yes/no) ${this.overlay.buffer}_`;
      s.writeLine(rows - 1, 0, line.slice(0, cols), { attrs: ['bold'], fg: 'yellow' });
    }
    if (this.overlay?.kind === 'confirm') {
      s.writeLine(rows - 1, 0, `${this.overlay.prompt} (y/n)`.slice(0, cols), { attrs: ['bold'], fg: 'yellow' });
    }
    process.stdout.write(s.flush());
  }

  drawTransientPopup(s: Screen, rows: number, cols: number): void {
    const lines = this.transient.renderMenuLines();
    this.drawBoxedAt(s, lines, Math.max(0, Math.floor(rows / 4)), cols);
  }

  drawBoxed(s: Screen, lines: string[], rows: number, cols: number): void {
    this.drawBoxedAt(s, lines, Math.max(0, Math.floor(rows / 3)), cols);
  }

  drawBoxedAt(s: Screen, lines: string[], topRow: number, cols: number): void {
    const width = Math.min(cols - 2, Math.max(...lines.map(l => l.length)) + 2);
    const height = lines.length + 2;
    // shadow box
    for (let r = 0; r < height; r++) {
      const row = topRow + r;
      if (row >= s.rows) break;
      const border = r === 0 ? '┌' : r === height - 1 ? '└' : '│';
      const borderR = r === 0 ? '┐' : r === height - 1 ? '┘' : '│';
      let line = '';
      if (r === 0 || r === height - 1) line = '─'.repeat(width - 2);
      else {
        const content = (lines[r - 1] ?? '').slice(0, width - 2);
        line = content.padEnd(width - 2);
      }
      const text = `${border}${line}${borderR}`;
      s.writeLine(row, 1, text.slice(0, cols - 2), { bg: 'black', attrs: ['bold'] });
    }
  }

  setStatus(msg: string): void { this.statusMessage = msg; this.draw(); }
  drawCurrent(): void { this.draw(); }

  // ---------- key handling ----------
  private busy = false;
  private queuedKey: string | undefined;
  async handleKey(id: string): Promise<void> {
    // overlays first
    if (this.overlay?.kind === 'prompt') { this.handlePromptKey(id); return; }
    if (this.overlay?.kind === 'typed') { this.handleTypedConfirmKey(id); return; }
    if (this.overlay?.kind === 'confirm') { await this.handleConfirmKey(id); return; }
    if (this.overlay?.kind === 'completion') { this.handleCompletionKey(id); return; }
    if (id === 'C-u' && !this.transient.active) {
      this.prefixCus = Math.min(this.prefixCus + 1, 4);
      this.draw();
      return;
    }
    const cus = this.prefixCus;
    if (this.prefixCus > 0) this.prefixCus = 0;
    if (this.transient.active) {
      // Commands inside a transient may open a prompt overlay and await further keys;
      // the main loop must keep running to route them. Queue (don't drop) while busy.
      if (this.busy) { this.queuedKey = id; return; }
      this.busy = true;
      void this.transient.handleKey(id)
        .finally(() => {
          this.busy = false;
          this.drawCurrent();
          const q = this.queuedKey;
          this.queuedKey = undefined;
          if (q) void this.handleKey(q);
        });
      return;
    }

    const buf = this.buffer;
    // per-type section keymaps (magit-TYPE-section-map analog)
    const row = buf.currentRow();
    const typeHandler = row ? lookupSectionKey(row.section.type, id) : undefined;
    if (typeHandler) { typeHandler({ section: row!.section, row: row! }); this.drawCurrent(); return; }

    switch (id) {
      case 'q':
        if (cus >= 2) {
          const n = this.views.closeRepoViews(this.repoRoot);
          this.statusMessage = n > 0 ? `Closed ${n} view${n === 1 ? '' : 's'}` : 'No extra views';
        } else if (cus === 1) {
          if (this.buffer === this.views.status) { this.running = false; return; }
          this.views.closeCurrent();
          this.statusMessage = 'Closed view';
        } else {
          if (this.buffer === this.views.status) { this.running = false; return; }
          this.views.bury();
          this.statusMessage = '';
        }
        return;
      case '?': this.transient.open('dispatch'); return;
      case '$': this.openProcessView(); return;
      case 'g': await this.refreshCurrentAndStatus(); this.statusMessage = 'Refreshed'; return;
      case 'G': await this.refreshAll(); this.statusMessage = 'Refreshed all buffers'; return;
      // navigation (line-wise)
      case '<down>': case 'j': case 'C-n': buf.moveCursor(1); return;
      case '<up>': case 'C-p': buf.moveCursor(-1); return;
      case '<prior>': buf.moveCursor(-(this.visibleRows() - 2)); return;
      case '<next>': case ' ': buf.moveCursor(this.visibleRows() - 2); return;
      case '<home>': buf.cursor = 0; return;
      case '<end>': buf.cursor = buf.height - 1; return;
      // section movement (magit-section-backward/-forward/-siblings/up)
      case 'p': movePreviousSection(buf); return;
      case 'n': moveNextSection(buf); return;
      case 'M-p': movePreviousSibling(buf); return;
      case 'M-n': moveNextSibling(buf); return;
      case '^': moveToParent(buf); return;
      // region / selection
      case 'C-SPC': buf.setMark(); this.statusMessage = 'Mark set'; return;
      case 'C-g': buf.clearMark(); return;
      case 'C-x C-x': buf.exchangePointAndMark(); return;
      // section visibility
      case 'TAB': {
        const r = buf.currentRow();
        if (r && !r.section.isRoot) { r.section.hidden = !r.section.hidden; buf.refreshRows(); }
        return;
      }
      case 'S-TAB': cycleGlobalVisibility(buf.root); buf.refreshRows(); return;
      case 'M-TAB': cycleDiffVisibility(buf.root); buf.refreshRows(); return;
      case 'C-c TAB': {
        const r = buf.currentRow();
        if (r && !r.section.isRoot) { cycleSectionVisibility(r.section); buf.refreshRows(); }
        return;
      }
      case '1': case '2': case '3': case '4': {
        showLevelAround(buf.currentRow(), Number(id));
        buf.refreshRows();
        return;
      }
      case 'M-1': case 'M-2': case 'M-3': case 'M-4': {
        showLevelAll(buf.root, Number(id.slice(2)));
        buf.refreshRows();
        return;
      }
      // introspection
      case 'H': this.describeSectionAtPoint(); return;
      case 'L': this.toggleBufferLock(); return;
      // core dwim keys (same as dispatch)
      case 's': return this.stageAtPoint(false);
      case 'S': await this.execCommand('stage-all', []); return;
      case 'u': return this.stageAtPoint(true);
      case 'U': await this.run(() => unstageAllOp(this.ctx), 'Unstaged all'); return;
      case 'a': return this.applyAtPoint(false);
      case 'v': return this.applyAtPoint(true);
      case 'k': return this.discardAtPoint();
      case 'c': this.transient.open('commit'); return;
      case 'b': this.transient.open('branch'); return;
      case 'z': this.transient.open('stash'); return;
      case 'P': this.transient.open('push'); return;
      case 'F': this.transient.open('pull'); return;
      case 'f': this.transient.open('fetch'); return;
      case 'm': this.transient.open('merge'); return;
      case 'r': this.transient.open('rebase'); return;
      case 'V': this.transient.open('revert'); return;
      case 'A': this.transient.open('cherry-pick'); return;
      case 'X': this.transient.open('reset'); return;
      case 'x': return this.resetQuickly();
      case 't': this.transient.open('tag'); return;
      case 'M': this.transient.open('remote'); return;
      case 'l': this.transient.open('log'); return;
      case 'd': this.transient.open('diff'); return;
      case 'i': this.transient.open('ignore'); return;
      case 'Z': this.transient.open('worktree'); return;
      case 'y': this.showRefsBuffer(); return;
      case 'RET': return this.visitAtPoint();
      default:
        return;
    }
  }

  visibleRows(): number { return (process.stdout.rows ?? 24) - 3; }

  describeSectionAtPoint(): void {
    const row = this.buffer.currentRow();
    const lineage = describeSectionBriefly(row);
    const hookSec = row ? [...row.path].reverse().find(s => s.hookName) : undefined;
    const hook = hookSec?.hookName ? ` inserted by ${hookSec.hookName}` : '';
    this.statusMessage = `${lineage}${hook}`;
  }

  toggleBufferLock(): void {
    const b = this.buffer;
    if (b === this.views.status) { this.statusMessage = 'The status buffer cannot be locked'; return; }
    const locked = b.meta.locked !== true;
    b.meta.locked = locked;
    const spec: ViewSpec = { mode: b.mode.name, value: String(b.meta.value ?? ''), locked };
    b.name = locked ? bufferName(spec, this.repoRoot, new Set()) : bufferName({ ...spec, locked: false }, this.repoRoot, new Set());
    this.statusMessage = locked ? `Locked ${b.name}` : `Unlocked to ${b.name}`;
  }

  // ---------- prompt/confirm primitives ----------
  ask(prompt: string): void {
    this.overlay = { kind: 'prompt', prompt, buffer: '' };
  }

  handlePromptKey(id: string): void {
    const ov = this.overlay as Extract<OverlayState, { kind: 'prompt' }>;
    if (id === 'RET') {
      const value = ov.buffer ?? '';
      this.overlay = undefined;
      this.pendingPromptResolve?.(value);
    } else if (id === 'C-u') { ov.buffer = '';
    } else if (id === 'DEL') { ov.buffer = (ov.buffer ?? '').slice(0, -1);
    } else if (id === 'ESC' || id === 'C-c') {
      this.overlay = undefined;
      this.pendingPromptResolve?.('');
    } else if (id.startsWith('M-')) { /* ignore alt combos */
    } else if (id.length === 1) { ov.buffer = (ov.buffer ?? '') + id; }
    this.draw();
  }

  private pendingPromptResolve?: (v: string) => void;

  prompt(text: string, _default?: string): Promise<string> {
    return new Promise(resolve => {
      this.pendingPromptResolve = v => resolve(v);
      this.overlay = { kind: 'prompt', prompt: text, buffer: '' };
    });
  }

  confirm(text: string): Promise<boolean> {
    return new Promise(resolve => {
      this.overlay = { kind: 'confirm', prompt: text };
      this.confirmResolver = resolve;
    });
  }

  /** Typed yes/no escalation (magit-slow-confirm tier). */
  typedConfirm(text: string): Promise<boolean> {
    return new Promise(resolve => {
      this.overlay = { kind: 'typed', prompt: text, buffer: '' };
      this.typedConfirmResolver = resolve;
    });
  }

  private confirmResolver?: (v: boolean) => void;
  private typedConfirmResolver?: (v: boolean) => void;

  async handleConfirmKey(id: string): Promise<void> {
    const yes = id === 'y' || id === 'Y' || id === 'RET';
    const no = id === 'n' || id === 'N' || id === 'ESC';
    if (!yes && !no) return;
    this.overlay = undefined;
    this.confirmResolver?.(yes);
  }

  handleTypedConfirmKey(id: string): void {
    const ov = this.overlay as Extract<OverlayState, { kind: 'typed' }>;
    if (id === 'RET') {
      const v = ov.buffer.trim().toLowerCase();
      this.overlay = undefined;
      this.typedConfirmResolver?.(v === 'yes');
    } else if (id === 'DEL') { ov.buffer = ov.buffer.slice(0, -1);
    } else if (id === 'ESC' || id === 'C-g') {
      this.overlay = undefined;
      this.typedConfirmResolver?.(false);
    } else if (id.length === 1) { ov.buffer += id; }
    this.draw();
  }

  /** Framework gate used by destructive commands ([MAP:confirm]). */
  async gatedConfirm(req: ConfirmRequest): Promise<boolean> {
    return confirmAction(this, this.confirmConfig, req);
  }

  // ---------- completion overlay ([MAP:completion]) ----------
  async pickFrom(items: string[], prompt: string, opts?: Partial<CompletingReadOpts>): Promise<string | undefined> {
    if (items.length === 0) { this.statusMessage = prompt + ': nothing to choose'; return undefined; }
    const full: CompletingReadOpts = {
      collection: items,
      prompt,
      requireMatch: true,
      ...opts,
    };
    const state = initCompletion(full);
    this.overlay = { kind: 'completion', opts: full, state };
    while (true) {
      this.draw();
      const key = await this.takeKey();
      const action = completionKey(state, full, key);
      if (action === 'abort') { this.overlay = undefined; this.statusMessage = 'Abort'; return undefined; }
      if (action === 'done') { this.overlay = undefined; return state.done?.value; }
    }
  }

  handleCompletionKey(id: string): void {
    const ov = this.overlay as Extract<OverlayState, { kind: 'completion' }>;
    const action = completionKey(ov.state, ov.opts, id);
    if (action === 'abort') {
      this.overlay = undefined;
      this.completionInlineResolver?.(undefined);
      this.completionInlineResolver = undefined;
    } else if (action === 'done') {
      const value = ov.state.done?.value;
      this.overlay = undefined;
      this.completionInlineResolver?.(value);
      this.completionInlineResolver = undefined;
    }
    this.draw();
  }

  private completionInlineResolver?: (v: string | undefined) => void;

  // ---------- command plumbing ----------
  async run(fn: () => unknown, successMsg?: string): Promise<void> {
    try {
      await fn();
      await this.refresh();
      if (successMsg) this.statusMessage = successMsg;
    } catch (e) {
      this.statusMessage = `error: ${(e as Error).message}`;
    }
    this.draw();
  }

  /** Streaming side-effect run ([MAP:process]): output flows inline into the
   * log view; network operations do not block the UI contract. */
  async runStreaming(program: 'git' | 'shell', args: string[], cwd?: string): Promise<void> {
    const sub = program === 'shell' ? args.join(' ').split(/\s+/)[0] ?? '' : (args.find(a => !a.startsWith('-')) ?? '');
    this.processIndicator = { text: ` ${program === 'shell' ? '' : 'git '}${sub}`.trimEnd(), failed: false };
    this.statusMessage = program === 'shell' ? 'Running shell command …' : 'Running git …';
    this.draw();
    const entry = await spawnLogged(this.ctx, this.processLog, program, args, {
      onSpawn: (e, child) => this.streamingChild.set(e.id, child),
      onAppend: () => {
        const cur = this.buffer;
        if (cur.meta.kind === 'process') { this.rebuildView(cur); }
        this.drawCurrent();
      },
    }, cwd);
    await this.refresh();
    const code = entry.exitCode ?? 0;
    if (code === 0) {
      this.processIndicator = undefined;
      this.statusMessage = program === 'shell' ? 'Shell command finished' : 'Git finished';
    } else {
      const summary = scanErrorSummary(entry.output) ?? `exit code ${code}`;
      this.processIndicator = { text: ` git ${sub}`, failed: true };
      const hint = this.suppressProcessHint ? '' : ' (Type $ to see the process log)';
      this.statusMessage = `Git error: ${summary}${hint}`;
    }
    this.draw();
  }

  openProcessView(): void {
    const name = bufferName({ mode: 'process' }, this.repoRoot, new Set());
    const existing = this.views.all.find(b => b.meta.kind === 'process' && b.repoRoot === this.repoRoot);
    const b = existing ?? new MagitBuffer({ name: 'process', title: 'Git Processes' }, name);
    b.repoRoot = this.repoRoot;
    b.meta.kind = 'process';
    b.setRoot(buildProcessSections(this.processLog.entries, !this.isVisible(b)));
    this.views.open(b);
    this.registerProcessKeys(b);
    this.draw();
  }

  private processKeysRegistered = false;
  registerProcessKeys(_b: MagitBuffer): void {
    if (this.processKeysRegistered) return;
    this.processKeysRegistered = true;
  }

  // ---------- process kill (two-stage k) ----------
  async killProcessAtPoint(): Promise<void> {
    const row = this.buffer.currentRow();
    const sec = row && enclosingSectionOfType(row, ['process']);
    const entry = sec?.value as ProcessEntry | undefined;
    if (!entry || entry.state !== 'running') { this.statusMessage = 'No running process at point'; return; }
    const state = this.killedChildren.get(entry.id);
    if (state?.sigint) {
      state.child?.kill('SIGKILL');
      return;
    }
    const ok = await this.gatedConfirm({ action: 'kill-process' });
    if (!ok) return;
    const child = this.streamingChild.get(entry.id);
    child?.kill('SIGINT');
    this.killedChildren.set(entry.id, { child, sigint: true });
  }

  private streamingChild = new Map<number, import('child_process').ChildProcess>();

  /** Execute a transient command by id (the big switchboard). */
  async execCommand(cmd: string, args: string[]): Promise<void> {
    const ctx = this.ctx;
    const argStr = args.filter(a => a.startsWith('-') && !a.startsWith('--set-upstream='));
    switch (cmd) {
      // staging family
      case 'stage': return this.stageAtPoint(false);
      case 'unstage': return this.stageAtPoint(true);
      case 'stage-all': {
        if (this.repo.indexChanges.length > 0) {
          const ok = await this.gatedConfirm({ action: 'stage-all-changes' });
          if (!ok) return;
        }
        await this.run(() => stageAllOp(ctx), 'Staged all');
        return;
      }
      case 'unstage-all': {
        if (this.repo.workingTreeChanges.length > 0 || this.repo.untrackedFiles.length > 0) {
          const ok = await this.gatedConfirm({ action: 'unstage-all-changes' });
          if (!ok) return;
        }
        await this.run(() => unstageAllOp(ctx), 'Unstaged all');
        return;
      }
      case 'discard': return this.discardAtPoint();
      case 'apply': return this.applyAtPoint(false);
      case 'reverse': return this.applyAtPoint(true);
      case 'refresh': await this.refreshCurrentAndStatus(); return;
      case 'refresh-all': await this.refreshAll(); return;
      case 'quit': return void this.handleKey('q');

      // commit family
      case 'commit-create': {
        const msg = await this.prompt('Commit message');
        if (!msg) { this.statusMessage = 'Aborted'; return; }
        await this.run(() => ctx.runChecked(['commit', ...argStr, '-m', msg]), 'Committed');
        return;
      }
      case 'commit-amend': {
        const msg = await this.prompt('Amended message');
        await this.run(async () => { ctx.runChecked(['commit', '--amend', ...(msg ? ['-m', msg] : [])]); }, 'Amended');
        return;
      }
      case 'commit-extend': await this.run(() => extendCommit(ctx.repoRoot), 'Extended'); return;
      case 'commit-reword': {
        const msg = await this.prompt('New message');
        await this.run(() => ctx.run(['commit', '--amend', '-m', msg]), 'Reworded');
        return;
      }
      case 'commit-fixup': case 'commit-squash': case 'commit-instant-fixup': case 'commit-instant-squash': {
        const target = await this.pickCommit(cmd.includes('squash') ? 'Squash into' : 'Fixup into');
        if (!target) return;
        const flag = cmd.includes('fixup') ? '--fixup' : '--squash';
        if (cmd.startsWith('commit-instant')) {
          await this.run(() => cmd.endsWith('fixup')
            ? instantFixup(ctx.repoRoot, target)
            : instantSquash(ctx.repoRoot, target), 'Instant applied');
        } else {
          await this.run(() => ctx.run(['commit', flag, target]), 'Created');
        }
        return;
      }
      case 'commit-augment': {
        const target = await this.pickCommit('Augment');
        if (!target) return;
        await this.run(() => ctx.run(['commit', '--amend', '--no-edit', target]), 'Augmented');
        return;
      }

      // branch family
      case 'branch-checkout': case 'branch-checkout-local': {
        const ref = cmd === 'branch-checkout-local'
          ? await this.pickBranch('Checkout local branch')
          : await this.pickRef('Checkout');
        if (ref) await this.run(() => branchCmds.checkout(ctx, ref), `Checked out ${ref}`);
        return;
      }
      case 'branch-create': {
        const name = await this.prompt('Branch name');
        if (name) await this.run(() => branchCmds.branchCreate(ctx, name, 'HEAD', false), `Created ${name}`);
        return;
      }
      case 'branch-create-checkout': {
        const name = await this.prompt('Branch name');
        const from = await this.pickRef('Starting at', true);
        if (name && from) await this.run(() => branchCmds.branchCreate(ctx, name, from, true), `On ${name}`);
        return;
      }
      case 'branch-spinoff': {
        const name = await this.prompt('Spin-off branch name');
        if (name) await this.run(() => branchCmds.spinoff(ctx, name), `Spun off to ${name}`);
        return;
      }
      case 'branch-rename': {
        const oldN = await this.pickBranch('Rename branch');
        const newN = oldN ? await this.prompt(`New name for ${oldN}`) : '';
        if (oldN && newN) await this.run(() => branchCmds.branchRename(ctx, oldN, newN), `Renamed to ${newN}`);
        return;
      }
      case 'branch-delete': {
        const b = await this.pickBranch('Delete branch');
        if (!b) return;
        let r = branchCmds.branchDelete(ctx, b);
        if (r !== 0) {
          const ok = await this.gatedConfirm({ action: 'delete-unmerged-branch', prompt: `Delete unmerged branch ${b}` });
          if (!ok) return;
          r = ctx.run(['branch', '-D', b]).code;
        }
        await this.refresh();
        this.statusMessage = r === 0 ? `Deleted ${b}` : 'Delete failed';
        this.draw();
        return;
      }
      case 'branch-reset': {
        const b = await this.pickBranch('Reset branch');
        const to = b ? await this.pickRef('Reset to', true) : '';
        if (b && to) await this.run(() => branchCmds.branchReset(ctx, b, to), `Reset ${b}`);
        return;
      }
      case 'branch-set-upstream': {
        const upstream = await this.pickRef('Upstream for current branch', false, true);
        if (upstream && this.repo.HEAD) await this.run(() => branchCmds.setUpstream(ctx, this.repo.HEAD!.name!, upstream));
        return;
      }
      case 'branch-unset-upstream':
        if (this.repo.HEAD?.name) {
          const bn = this.repo.HEAD.name;
          await this.run(() => branchCmds.setUpstream(ctx, bn, undefined));
        }
        return;
      case 'branch-toggle-rebase': {
        const b = this.repo.HEAD?.name;
        if (!b) return;
        const cur = ctx.config(`branch.${b}.rebase`);
        const next = cur === undefined ? 'true' : cur === 'true' ? 'false' : undefined;
        if (next === undefined) ctx.run(['config', '--unset', `branch.${b}.rebase`]);
        else ctx.setConfig(`branch.${b}.rebase`, next);
        await this.refresh();
        this.statusMessage = next === undefined ? `Unset branch.${b}.rebase` : `branch.${b}.rebase = ${next}`;
        this.draw();
        return;
      }
      case 'branch-set-pushremote': {
        const b = this.repo.HEAD?.name;
        const r = b ? await this.pickRemote('pushRemote for current branch') : undefined;
        if (b && r) { ctx.setConfig(`branch.${b}.pushRemote`, r); this.statusMessage = `branch.${b}.pushRemote = ${r}`; this.draw(); }
        return;
      }
      case 'branch-edit-description': {
        const b = this.repo.HEAD?.name;
        const d = b ? await this.prompt('Branch description') : '';
        if (b && d) { ctx.setConfig(`branch.${b}.description`, d); this.statusMessage = 'Description saved'; this.draw(); }
        return;
      }
      case 'branch-update-default': {
        const r = await this.pickRemote('Update default branch of remote');
        if (r) await this.run(() => ctx.runChecked(['remote', 'set-head', r, '--auto']), `Updated HEAD of ${r}`);
        return;
      }

      // remote family
      case 'remote-add': {
        const name = await this.prompt('Remote name');
        const url = name ? await this.prompt('URL') : '';
        if (name && url) await this.runStreaming('git', ['remote', 'add', ...argStr, name, url]);
        return;
      }
      case 'remote-remove': {
        const r = await this.pickRemote('Remove remote');
        if (r) await this.runStreaming('git', ['remote', 'remove', r]);
        return;
      }
      case 'remote-rename': {
        const r = await this.pickRemote('Rename remote');
        const n = r ? await this.prompt('New name') : '';
        if (r && n) await this.runStreaming('git', ['remote', 'rename', r, n]);
        return;
      }
      case 'remote-set-url': {
        const r = await this.pickRemote('Remote');
        const url = r ? await this.prompt('New URL') : '';
        if (r && url) await this.runStreaming('git', ['remote', 'set-url', r, url]);
        return;
      }
      case 'remote-prune': {
        const r = await this.pickRemote('Prune remote');
        if (r) await this.runStreaming('git', ['remote', 'prune', r]);
        return;
      }

      // fetch family ([MAP:process] streaming)
      case 'fetch-pushremote': {
        const remote = this.pushRemoteName();
        if (!remote) { this.statusMessage = 'No push-remote configured'; return; }
        await this.runStreaming('git', ['fetch', ...argStr, remote]);
        return;
      }
      case 'fetch-upstream': {
        const u = this.repo.HEAD?.upstream?.remote;
        if (!u) { this.statusMessage = 'No upstream configured'; return; }
        await this.runStreaming('git', ['fetch', ...argStr, u]);
        return;
      }
      case 'fetch-other': {
        const r = await this.pickRemote('Fetch from');
        if (r) await this.runStreaming('git', ['fetch', ...argStr, r]);
        return;
      }
      case 'fetch-all': await this.runStreaming('git', ['fetch', ...argStr, '--all']); return;
      case 'fetch-all-prune': await this.runStreaming('git', ['remote', 'update', '--prune']); return;
      case 'fetch-branch': {
        const remote = await this.pickRemote('From remote');
        const br = remote ? await this.prompt('Branch on remote') : '';
        if (remote && br) await this.runStreaming('git', ['fetch', ...argStr, remote, br]);
        return;
      }
      case 'fetch-refspec': {
        const remote = await this.pickRemote('Remote');
        const spec = remote ? await this.prompt('Refspec') : '';
        if (remote && spec) await this.runStreaming('git', ['fetch', ...argStr, remote, spec]);
        return;
      }
      case 'fetch-modules': this.transient.open('fetch-modules'); return;
      case 'fetch-modules-run':
        await this.runStreaming('git', ['submodule', 'foreach', '--recursive', 'git', 'fetch']);
        return;

      // pull family
      case 'pull-upstream': {
        const u = this.repo.HEAD?.upstream;
        if (!u) { this.statusMessage = 'No upstream configured'; return; }
        await this.runStreaming('git', ['pull', ...argStr, u.remote, u.name]);
        return;
      }
      case 'pull-pushremote': {
        const remote = this.pushRemoteName();
        const br = this.repo.HEAD?.name;
        if (remote && br) await this.runStreaming('git', ['pull', ...argStr, remote, br]);
        else this.statusMessage = 'No push-remote configured';
        return;
      }
      case 'pull-other': {
        const where = await this.pickRef('Pull from');
        if (where) await this.runStreaming('git', ['pull', ...argStr, where]);
        return;
      }

      // push family
      case 'push-upstream': {
        const u = this.repo.HEAD?.upstream;
        if (!u) { this.statusMessage = 'No upstream configured'; return; }
        await this.runStreaming('git', ['push', ...argStr, u.remote, `refs/heads/${this.repo.HEAD!.name}`]);
        return;
      }
      case 'push-pushremote': {
        const remote = this.pushRemoteName();
        const br = this.repo.HEAD?.name;
        if (remote && br) await this.runStreaming('git', ['push', ...argStr, remote, br]);
        else this.statusMessage = 'No push-remote configured';
        return;
      }
      case 'push-other': {
        const remote = await this.pickRemote('Push to remote');
        const br = this.repo.HEAD?.name;
        if (!remote || !br) return;
        const wargs = ['push', ...argStr];
        if (!this.repo.HEAD?.upstream) {
          const ok = await this.gatedConfirm({
            action: 'set-and-push',
            prompt: `Really use "${remote}" as upstream and push "${br}" there`,
          });
          if (!ok) return;
          wargs.push('--set-upstream');
        }
        wargs.push(remote, br);
        await this.runStreaming('git', wargs);
        return;
      }
      case 'push-other-branch': {
        const remote = await this.pickRemote('Remote');
        const local = remote ? await this.pickBranch('Local branch') : '';
        if (remote && local) await this.runStreaming('git', ['push', ...argStr, remote, local]);
        return;
      }
      case 'push-refspecs': {
        const remote = await this.pickRemote('Remote');
        const specs = remote ? await this.prompt('Refspecs (comma sep)') : '';
        if (remote && specs) await this.runStreaming('git', ['push', ...argStr, remote, ...specs.split(',').map(x => x.trim())]);
        return;
      }
      case 'push-matching': await this.runStreaming('git', ['push', ...argStr, '--matching']); return;
      case 'push-tags': await this.runStreaming('git', ['push', ...argStr, '--tags']); return;
      case 'push-tag': {
        const tag = await this.pickTag('Push tag');
        if (tag) await this.runStreaming('git', ['push', ...argStr, 'origin', `refs/tags/${tag}`]);
        return;
      }

      // log family
      case 'log-current': return this.showLog([this.repo.HEAD?.name ?? 'HEAD']);
      case 'log-head': return this.showLog(['HEAD']);
      case 'log-branches': return this.showLog(['--branches']);
      case 'log-all-branches': return this.showLog(['--all']);
      case 'log-all': return this.showLog(['--all', '--tags']);
      case 'reflog': return this.showTextBuffer('Reflog', ctx.run(['reflog', '-n', '200']).stdout);
      case 'reflog-head': return this.showTextBuffer('Reflog HEAD', ctx.run(['reflog', 'show', 'HEAD', '-n', '200']).stdout);
      case 'shortlog': {
        const out = ctx.run(['shortlog', '-sn', '--all']).stdout || ctx.run(['shortlog', '-sn']).stdout;
        return this.showTextBuffer('Shortlog', out);
      }

      // diff family
      case 'diff-dwim': return this.diffDwim();
      case 'diff-staged': return this.showDiff(['diff', '--cached', '--no-color']);
      case 'diff-unstaged': return this.showDiff(['diff', '--no-color']);
      case 'diff-worktree': return this.showDiff(['diff', 'HEAD', '--no-color']);
      case 'diff-range': {
        const range = await this.prompt('Range (A..B)');
        if (range) return this.showDiff(['diff', range, '--no-color']);
        return;
      }
      case 'diff-paths': {
        const f = await this.pickFile('Diff paths');
        if (f) return this.showDiff(['diff', '--no-color', '--', f]);
        return;
      }
      case 'show-commit': {
        const c = this.commitAtPoint() ?? await this.pickCommit('Show commit');
        if (c) return this.showCommit(c);
        return;
      }
      case 'stash-show-prompt': {
        const i = await this.pickStashIndex('Show stash');
        if (i !== undefined) return this.showTextBuffer(`stash@{${i}}`, ctx.run(['stash', 'show', '-p', `stash@{${i}}`]).stdout);
        return;
      }
      case 'toggle-refine-hunk': case 'toggle-file-filter': case 'switch-range-type': case 'flip-revs':
        this.statusMessage = 'not implemented yet';
        return;
      case 'refresh-buffer-args': {
        const b = this.buffer;
        b.meta.args = [...this.transient.args];
        await this.rebuildView(b);
        this.statusMessage = 'Refreshed with new arguments';
        return;
      }

      // stash family
      case 'stash-both': {
        const msg = await this.prompt('Stash message (optional)');
        await this.runStreaming('git', ['stash', 'push', ...(msg ? ['-m', msg] : []), '-u']);
        return;
      }
      case 'stash-index': await this.run(() => branchCmds.stashPush(ctx, undefined, ['--keep-index']), 'Stashed index'); return;
      case 'stash-worktree': await this.run(() => branchCmds.stashPush(ctx, undefined, ['--keep-index']), 'Stashed worktree'); return;
      case 'stash-keep-index': await this.run(() => branchCmds.stashPush(ctx, undefined, ['--keep-index'])); return;
      case 'stash-push': {
        const paths = await this.pickFile('Stash path (empty=all)');
        await this.runStreaming('git', ['stash', 'push', ...(paths ? ['--', paths] : [])]);
        return;
      }
      case 'snapshot-both': case 'snapshot-index': case 'snapshot-worktree': {
        await this.run(() => branchCmds.stashPush(ctx, 'snapshot', ['-u']));
        return;
      }
      case 'snapshot-wip':
        await this.run(() => branchCmds.stashPush(ctx, 'wip', ['-u']));
        return;
      case 'stash-pop': {
        const i = await this.pickStashIndex('Pop stash');
        if (i !== undefined) await this.run(() => branchCmds.stashPop(ctx, i), 'Popped');
        return;
      }
      case 'stash-apply': {
        const i = await this.pickStashIndex('Apply stash');
        if (i !== undefined) await this.run(() => branchCmds.stashApply(ctx, i), 'Applied');
        return;
      }
      case 'stash-drop': {
        const labels = this.repo.stashes.map(s => `stash@{${s.index}} ${s.message}`);
        const picked = await this.pickFrom(labels, 'Drop stash', { fallbackDefault: labels[0] });
        if (!picked) return;
        const idx = this.repo.stashes[labels.indexOf(picked)]!.index;
        const ok = await this.gatedConfirm({ action: 'drop-stashes', prompt: `Drop stash@{${idx}}` });
        if (!ok) return;
        await this.run(() => branchCmds.stashDrop(ctx, idx), 'Dropped');
        return;
      }
      case 'stash-list': return this.showTextBuffer('Stashes', ctx.run(['stash', 'list']).stdout || '(none)');
      case 'stash-show': {
        const i = await this.pickStashIndex('Show stash');
        if (i !== undefined) return this.showTextBuffer(`stash@{${i}}`, ctx.run(['stash', 'show', '-p', `stash@{${i}}`]).stdout);
        return;
      }
      case 'stash-branch': {
        const b = await this.prompt('Branch name');
        const i = b ? await this.pickStashIndex('Stash') : undefined;
        if (b && i !== undefined) await this.run(() => branchCmds.stashBranch(ctx, b, i));
        return;
      }
      case 'stash-branch-here': { const i = await this.pickStashIndex('Branch here'); if (i !== undefined) await this.run(() => branchCmds.stashBranch(ctx, `stash-${Date.now()}`, i)); return; }
      case 'stash-format-patch': { const i = await this.pickStashIndex('Format patch'); if (i !== undefined) return this.showTextBuffer('Patch', ctx.run(['stash', 'show', '-p', `stash@{${i}}`]).stdout); return; }

      // merge family
      case 'merge-plain': case 'merge-editmsg': case 'merge-nocommit': case 'merge-absorb': case 'merge-dissolve': {
        if (this.repo.mergeInProgress) { this.statusMessage = 'Merge already in progress'; return; }
        if ((this.repo.workingTreeChanges.length > 0)) {
          const ok = await this.gatedConfirm({ action: 'merge-dirty', prompt: 'Merging with dirty worktree is risky. Continue' });
          if (!ok) return;
        }
        const extra = args.filter(a => a.startsWith('-'));
        const ref = await this.pickRef('Merge from');
        if (ref) await this.run(() => ctx.run(['merge', ...extra, ref]), `Merged ${ref}`);
        return;
      }
      case 'merge-squash': {
        const ref = await this.pickRef('Squash merge from');
        if (ref) await this.run(() => seqCmds.mergePlain(ctx, ref, ['--squash']), 'Squash merged (index only)');
        return;
      }
      case 'merge-preview': {
        const ref = await this.pickRef('Preview merge with');
        if (ref) return this.showTextBuffer(`Merge preview ${ref}`, ctx.run(['merge-tree', '$(git rev-parse HEAD)', ref]).stdout);
        return;
      }
      case 'merge-abort': {
        const ok = await this.gatedConfirm({ action: 'abort-merge' });
        if (!ok) return;
        await this.run(() => seqCmds.mergeAbort(ctx), 'Merge aborted');
        return;
      }

      // rebase family
      case 'rebase-upstream': {
        const onto = await this.pickRef('Rebase onto', false, false, true);
        if (onto) await this.run(() => seqCmds.rebaseOnto(ctx, onto), 'Rebased');
        return;
      }
      case 'rebase-other': {
        const onto = await this.pickRef('Rebase onto');
        if (onto) await this.run(() => seqCmds.rebaseOnto(ctx, onto), 'Rebased');
        return;
      }
      case 'rebase-autosquash': {
        const onto = await this.pickRef('Autosquash onto');
        if (onto) await this.run(() => seqCmds.rebaseAutosquash(ctx, onto), 'Autosquashed');
        return;
      }
      case 'rebase-subset': {
        const base = await this.pickRef('Base (commits after this)');
        const onto = base ? await this.pickRef('Onto') : '';
        if (base && onto) await this.run(() => seqCmds.rebaseSubset(ctx, base, onto), 'Subset rebased');
        return;
      }
      case 'rebase-interactive': {
        const onto = await this.pickRef('Interactive rebase onto', true);
        if (onto) await this.suspendAndRun(() => ctx.interactive('git', ['rebase', '-i', onto]));
        return;
      }
      case 'rebase-continue': await this.suspendAndRun(() => ctx.interactive('git', ['rebase', '--continue'])); return;
      case 'rebase-skip': await this.run(() => seqCmds.rebaseSkip(ctx), 'Skipped'); return;
      case 'rebase-abort': {
        const ok = await this.gatedConfirm({ action: 'abort-rebase' });
        if (!ok) return;
        await this.run(() => seqCmds.rebaseAbort(ctx), 'Rebase aborted');
        return;
      }
      case 'rebase-edit-todo': await this.suspendAndRun(() => ctx.interactive('git', ['rebase', '-i', '--continue'])); return;
      case 'rebase-reword': {
        const c = await this.pickCommit('Reword commit');
        if (c) await this.suspendAndRun(() => ctx.interactive('git', ['rebase', '-i', `${c}^`]));
        return;
      }
      case 'rebase-remove': {
        const c = await this.pickCommit('Drop commit');
        if (c) await this.run(() => ctx.run(['rebase', '--onto', `${c}^`, c]));
        return;
      }

      // revert/cherry family
      case 'revert-commit': {
        const c = await this.pickCommit('Revert commit');
        if (c) await this.run(() => seqCmds.revertCommits(ctx, [c]), 'Reverted');
        return;
      }
      case 'revert-nocommit': {
        const c = await this.pickCommit('Revert (no commit)');
        if (c) await this.run(() => seqCmds.revertCommits(ctx, [c], true), 'Reverted to index');
        return;
      }
      case 'cherry-copy': {
        const c = await this.pickCommit('Pick commit');
        if (c) await this.run(() => seqCmds.cherryPick(ctx, [c]), 'Cherry-picked');
        return;
      }
      case 'cherry-apply': {
        const c = await this.pickCommit('Apply changes of commit');
        if (c) await this.run(() => seqCmds.cherryApplyChanges(ctx, [c]), 'Applied to index');
        return;
      }
      case 'sequencer-continue': await this.suspendAndRun(() => seqCmds.sequencerContinue(ctx)); return;
      case 'sequencer-skip': await this.run(() => seqCmds.sequencerSkip(ctx)); return;
      case 'sequencer-abort': {
        const ok = await this.gatedConfirm({
          action: this.repo.cherryPickingState ? 'abort-cherry-pick' : 'abort-revert',
        });
        if (!ok) return;
        await this.run(() => seqCmds.sequencerAbort(ctx), 'Sequence aborted');
        return;
      }

      // reset family
      case 'reset-mixed': case 'reset-soft': case 'reset-hard': case 'reset-keep': {
        const mode = cmd.split('-')[1] as 'mixed' | 'soft' | 'hard' | 'keep';
        const prompt = mode === 'hard' ? 'Hard reset current branch to' : `Reset --${mode} current branch to`;
        const to = await this.pickRef(prompt, true);
        if (to) await this.run(() => seqCmds.resetTo(ctx, to, mode), `Reset ${mode} to ${to}`);
        return;
      }
      case 'reset-index-to': {
        const to = await this.pickRef('Reset index to', true);
        if (to) await this.run(() => seqCmds.resetIndex(ctx, to));
        return;
      }
      case 'reset-worktree': {
        const to = await this.pickRef('Reset worktree to', true);
        if (to) await this.run(() => seqCmds.resetTo(ctx, to, 'mixed'));
        return;
      }
      case 'checkout-file': {
        const f = await this.pickFile('Checkout file');
        if (f) await this.run(() => seqCmds.checkoutFile(ctx, f), `Restored ${f}`);
        return;
      }
      case 'reset-quickly': await this.run(() => seqCmds.resetTo(ctx, 'HEAD', 'hard')); return;

      // tag family
      case 'tag-create': case 'tag-release': {
        const name = await this.prompt('Tag name');
        if (!name) return;
        const at = await this.pickRef('On ref', true);
        const msg = await this.prompt('Annotation (optional)');
        if (at) await this.run(() => branchCmds.tagCreate(ctx, name, at, msg || undefined), `Tagged ${name}`);
        return;
      }
      case 'tag-delete': {
        const t = await this.pickTag('Delete tag');
        if (!t) return;
        const ok = await this.gatedConfirm({ prompt: `Delete tag ${t}` });
        if (!ok) return;
        await this.run(() => branchCmds.tagDelete(ctx, [t]), `Deleted ${t}`);
        return;
      }
      case 'tag-prune': await this.run(() => branchCmds.tagPrune(ctx)); return;

      // notes
      case 'notes-edit': {
        const obj = this.commitAtPoint() ?? 'HEAD';
        const msg = await this.prompt('Note text');
        if (msg) await this.run(() => seqCmds.noteEdit(ctx, obj, msg), 'Note added');
        return;
      }
      case 'notes-remove': {
        const obj = this.commitAtPoint() ?? 'HEAD';
        await this.run(() => seqCmds.noteRemove(ctx, obj), 'Note removed');
        return;
      }
      case 'notes-prune': await this.run(() => seqCmds.notesPrune(ctx)); return;

      // ignore
      case 'gitignore-topdir': case 'gitignore-subdir': case 'gitignore-gitdir': case 'gitignore-system': {
        const pat = await this.prompt('Pattern to ignore');
        if (!pat) return;
        await this.run(() => {
          ctx.shell(`echo '${pat}' >> .gitignore`);
        }, `Ignored ${pat}`);
        return;
      }

      // worktree family
      case 'worktree-checkout': case 'worktree-branch': {
        const dir = await this.prompt('Worktree directory');
        const b = dir ? await this.pickRef('Branch', true) : '';
        if (dir && b) {
          const isBranch = this.repo.branches.some(br => br.name === b);
          const wargs = isBranch ? ['worktree', 'add', dir, b] : ['worktree', 'add', '-b', b, dir];
          await this.runStreaming('git', wargs);
        }
        return;
      }
      case 'worktree-move': {
        const list = ctx.run(['worktree', '--porcelain', 'list']).stdout.split('\n').filter(l => l.startsWith('worktree')).map(l => l.slice(9));
        const wt = await this.pickFrom(list, 'Move which worktree');
        const dest = wt ? await this.prompt('New location') : '';
        if (wt && dest) await this.runStreaming('git', ['worktree', 'move', wt, dest]);
        return;
      }
      case 'worktree-delete': {
        const list = ctx.run(['worktree', '--porcelain', 'list']).stdout.split('\n').filter(l => l.startsWith('worktree')).map(l => l.slice(9));
        const wt = await this.pickFrom(list, 'Delete which worktree');
        if (wt) await this.runStreaming('git', ['worktree', 'remove', wt]);
        return;
      }
      case 'worktree-status': return this.showTextBuffer('Worktrees', ctx.run(['worktree', 'list']).stdout);

      // bisect
      case 'bisect-start': await this.run(() => seqCmds.bisectStart(ctx)); return;
      case 'bisect-bad': await this.run(() => seqCmds.bisectMark(ctx, 'bad'), 'bad'); return;
      case 'bisect-good': await this.run(() => seqCmds.bisectMark(ctx, 'good'), 'good'); return;
      case 'bisect-skip': await this.run(() => seqCmds.bisectMark(ctx, 'skip'), 'skip'); return;
      case 'bisect-reset': {
        const ok = await this.gatedConfirm({ action: 'reset-bisect' });
        if (!ok) return;
        await this.run(() => seqCmds.bisectReset(ctx), 'Bisect reset');
        return;
      }
      case 'bisect-log': return this.showTextBuffer('Bisect log', seqCmds.bisectLog(ctx));

      // run (!): manual git/shell commands stream into the process log
      case 'git-command-topdir': case 'git-command-cwd': {
        const cmdline = await this.prompt(cmd === 'git-command-topdir' ? 'Git args (topdir)' : 'Git args (cwd)');
        if (cmdline) await this.runStreaming('git', cmdline.split(/\s+/).filter(Boolean));
        return;
      }
      case 'shell-command-topdir': case 'shell-command-cwd': {
        const cmdline = await this.prompt(cmd === 'shell-command-topdir' ? 'Shell command (topdir)' : 'Shell command (cwd)');
        if (cmdline) await this.runStreaming('shell', [cmdline]);
        return;
      }
      case 'spawn-gitk': await this.suspendAndRun(() => ctx.interactive('gitk', [])); return;
      case 'spawn-gitk-all': await this.suspendAndRun(() => ctx.interactive('gitk', ['--all'])); return;
      case 'spawn-git-gui': await this.suspendAndRun(() => ctx.interactive('git', ['gui'])); return;
      case 'spawn-git-gui-blame': {
        const f = await this.pickFile('Blame which file');
        if (f) await this.suspendAndRun(() => ctx.interactive('git', ['gui', 'blame', f]));
        return;
      }
      case 'spawn-mergetool': await this.suspendAndRun(() => ctx.interactive('git', ['mergetool'])); return;
      case 'version': {
        let v = '?';
        try { v = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../../package.json'), 'utf8')).version; } catch { /* keep ? */ }
        this.statusMessage = `tsmagit ${v}; ${ctx.gitVersion()}`;
        this.draw();
        return;
      }
      case 'toggle-git-debug':
        this.gitDebug = !this.gitDebug;
        this.statusMessage = `Git debug ${this.gitDebug ? 'enabled' : 'disabled'}`;
        this.draw();
        return;
      case 'kill-process': return this.killProcessAtPoint();

      // variables
      case 'set-variable': {
        const name = args[0] ?? await this.prompt('Variable name');
        const value = await this.prompt(`Value for ${name}`);
        if (name) {
          this.variables.set(name, value);
          this.statusMessage = `${name} = ${value}`;
          this.draw();
        }
        return;
      }

      // clone & init & misc
      case 'clone': {
        const url = await this.prompt('Clone URL');
        if (url) await this.runStreaming('git', ['clone', url, '.']);
        return;
      }
      case 'init': {
        const ok = await this.confirm(`git init in ${ctx.repoRoot}?`);
        if (ok) await this.run(() => ctx.run(['init']));
        return;
      }
      case 'cherries': case 'refs-head': case 'refs-current': case 'refs-other': case 'refs-count':
      case 'log-other': case 'log-merged': case 'log-index-wip': case 'log-worktree-wip':
      case 'cherry-harvest': case 'cherry-donate': case 'cherry-spinout': case 'cherry-spinoff':
      case 'rebase-pushremote': case 'branch-spinout': case 'submodule-add': case 'list-submodules':
      case 'submodule-register': case 'submodule-populate': case 'submodule-update': case 'submodule-sync':
      case 'submodule-depopulate': case 'submodule-remove': case 'subtree-add': case 'subtree-add-commit':
      case 'subtree-merge': case 'subtree-pull': case 'subtree-push': case 'subtree-split':
      case 'am-apply-patches': case 'am-apply-maildir': case 'am-continue': case 'am-skip': case 'am-abort':
      case 'patch-create': case 'patch-save': case 'patch-apply': case 'request-pull':
      case 'bisect-mark': case 'bisect-run': case 'bisect-run-start': case 'bisect-replay':
      case 'remote-configure': case 'clone-command':
        this.statusMessage = `command not implemented yet: ${cmd}`;
        return;
      default:
        this.statusMessage = `command not implemented yet: ${cmd}`;
        return;
    }
  }

  async suspendShell(cmdline: string): Promise<void> {
    await this.leaveScreen();
    const child = require('child_process');
    try { child.execSync(cmdline, { cwd: this.repoRoot, stdio: 'inherit' }); } catch { /* non-zero ok */ }
    await this.enterScreen();
    await this.refresh();
  }

  async suspendAndRun(fn: () => Promise<number>): Promise<void> {
    await this.leaveScreen();
    try { await fn(); } finally { await this.enterScreen(); }
    await this.refresh();
  }

  private leaveScreen(): void {
    process.stdout.write(NORMAL_SCREEN + SHOW_CURSOR);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  }
  private enterScreen(): void {
    process.stdout.write(ALT_SCREEN + HIDE_CURSOR);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
  }

  // ---------- at-point helpers ----------
  changeInfoAtPoint(): { file: string; kind: 'unstaged' | 'staged' | 'untracked' | 'unmerged'; hunkHeader?: string; hunkValue?: unknown } | undefined {
    const row = this.buffer.currentRow();
    if (!row) return undefined;
    let hunkSectionValue: unknown;
    for (let i = row.path.length - 1; i >= 0; i--) {
      const sec = row.path[i]!;
      if (sec.type === 'hunk') hunkSectionValue = sec.value;
      if (sec.type === 'file' || sec.type === 'untracked-file') {
        const v = sec.value as { change?: { file: string; status: ChangeStatus }; kind?: string };
        if (v?.change) {
          const kind = (v.kind as 'unstaged' | 'staged' | 'untracked' | 'unmerged') ??
            (v.change.status === ChangeStatus.Untracked ? 'untracked' : 'unstaged');
          return { file: v.change.file, kind, hunkValue: hunkSectionValue };
        }
      }
    }
    const m = /^\s*(modified|new file|deleted|renamed|copied|untracked|both modified)\s+(.+)$/.exec(row.text);
    if (m) {
      const file = m[2]!.includes(' -> ') ? m[2]!.split(' -> ')[1]! : m[2]!;
      const kind = m[1] === 'untracked' ? 'untracked' : 'unstaged';
      return { file, kind };
    }
    return undefined;
  }

  commitAtPoint(): string | undefined {
    const row = this.buffer.currentRow();
    if (!row) return undefined;
    const v = row.value as Partial<Commit> | undefined;
    if (v?.hash) return v.hash;
    const m = /\b([0-9a-f]{7,40})\b/.exec(row.text);
    return m?.[1];
  }

  /** Sections targeted by an apply-class command: the region's sibling
   * sections when a valid region exists, else the thing at point. */
  targetSections(types: string[]): Section[] {
    const buf = this.buffer;
    if (buf.hasRegion()) {
      const sel = buf.siblingSectionsInRegion();
      if ('sections' in sel) {
        return sel.sections.filter(s => types.includes(s.type));
      }
    }
    const row = buf.currentRow();
    const sec = row && enclosingSectionOfType(row, types);
    return sec ? [sec] : [];
  }

  async stageAtPoint(unstage: boolean): Promise<void> {
    // hunk-internal region first
    const linePatch = this.hunkRegionPatch();
    if (linePatch) {
      const flag = unstage ? '--reverse' : '--cached';
      await this.run(() => this.ctx.runChecked(['apply', '--whitespace=nowarn', '--recount', '--unidiff-zero', flag, '-'], linePatch.patch),
        unstage ? 'Unstaged lines' : 'Staged lines');
      return;
    }
    const targets = this.targetSections(['hunk', 'file']);
    if (targets.length > 1 || (targets.length === 1 && this.buffer.hasRegion())) {
      let n = 0;
      for (const t of targets) {
        if (t.type === 'hunk') {
          const v = t.value as { hunk?: { diff: string } };
          if (!v?.hunk) continue;
          const patch = patchForHunk(v.hunk as never);
          if (unstage) await unstageHunk(this.ctx, patch); else await stageHunk(this.ctx, patch);
          n++;
        } else if (t.type === 'file') {
          const v = t.value as { change?: { file: string }; kind?: string };
          if (!v?.change) continue;
          if (unstage && v.kind !== 'staged') continue;
          if (!unstage && v.kind === 'staged') continue;
          if (unstage) await unstageFile(this.ctx, v.change.file); else await stageFile(this.ctx, v.change.file);
          n++;
        }
      }
      if (n > 0) {
        await this.refreshCurrentAndStatus();
        this.statusMessage = `${unstage ? 'Unstaged' : 'Staged'} ${n} section${n === 1 ? '' : 's'}`;
        this.draw();
        return;
      }
    }
    const at = this.changeInfoAtPoint();
    if (!at) { this.statusMessage = 'Nothing to stage at point'; return; }
    if (unstage) {
      if (at.kind === 'staged') {
        if (at.hunkValue) {
          const st = await internalMagitStatus(this.repoRoot);
          const ch = st.indexChanges.find(c => c.file === at.file)!;
          const hunk = ch.hunks?.find(h => h.diff.split('\n')[0] === at.hunkHeader);
          if (hunk) { await this.run(() => unstageHunk(this.ctx, patchForHunk(hunk))); return; }
        }
        await this.run(() => unstageFile(this.ctx, at.file), `Unstaged ${at.file}`);
        return;
      }
      this.statusMessage = 'Not staged at point';
      return;
    }
    if (at.kind === 'staged') { this.statusMessage = 'Already staged'; return; }
    if (at.kind === 'untracked') {
      await this.run(() => stageFile(this.ctx, at.file), `Staged ${at.file}`);
      return;
    }
    if (at.hunkValue && this.hunkAtPoint()) {
      const hunk = this.hunkAtPoint();
      await this.run(() => stageHunk(this.ctx, patchForHunk(hunk!)));
      return;
    }
    await this.run(() => stageFile(this.ctx, at.file), `Staged ${at.file}`);
  }

  hunkAtPoint(): { diff: string; diffHeader: string; file: string } | undefined {
    const row = this.buffer.currentRow();
    if (!row) return undefined;
    for (let i = row.path.length - 1; i >= 0; i--) {
      const sec = row.path[i]!;
      if (sec.type === 'hunk') {
        const v = sec.value as { hunk?: { diff: string; diffHeader: string; file: string } };
        return v?.hunk;
      }
    }
    return undefined;
  }

  /**
   * The hunk-internal region: when mark+point sit inside one hunk body,
   * build a patch containing only the marked lines.
   */
  hunkRegionPatch(): { patch: string; file: string } | undefined {
    const buf = this.buffer;
    if (!buf.hasRegion()) return undefined;
    const range = buf.regionRange()!;
    const fromRow = buf.rows[range.from]!, toRow = buf.rows[range.to]!;
    // both endpoints must belong to the same hunk section
    const hunkSecFrom = enclosingSectionOfType(fromRow, ['hunk']);
    const hunkSecTo = enclosingSectionOfType(toRow, ['hunk']);
    if (!hunkSecFrom || hunkSecFrom !== hunkSecTo) return undefined;
    const bodyStart = buf.rows.findIndex(r => r.section === hunkSecFrom && r.text.startsWith('@@'));
    if (bodyStart < 0 || range.from <= bodyStart) return undefined;
    const v = hunkSecFrom.value as { hunk?: { diff: string; diffHeader: string; file: string } };
    const hunk = v?.hunk;
    if (!hunk) return undefined;
    const diffLines = hunk.diff.split('\n');
    const headerLine = diffLines[0]!;
    const body = diffLines.slice(1);
    const selected = body.slice(range.from - bodyStart - 1, range.to - bodyStart);
    const meaningful = selected.filter(l => l.startsWith('+') || l.startsWith('-'));
    if (meaningful.length === 0) return undefined;
    // reuse the real diff header (diff --git/index/---/+++ lines) verbatim
    const patch = [hunk.diffHeader.replace(/\n$/, ''), headerLine, ...selected].join('\n') + '\n';
    return { patch, file: hunk.file };
  }

  /** Apply/reverse class commands (`a` / `v`): apply the thing at point. */
  async applyAtPoint(reverse: boolean): Promise<void> {
    const linePatch = this.hunkRegionPatch();
    if (linePatch) {
      const flags = reverse ? ['--reverse'] : ['--cached'];
      await this.run(() => this.ctx.runChecked(['apply', '--whitespace=nowarn', '--recount', '--unidiff-zero', ...flags, '-'], linePatch.patch),
        reverse ? 'Reversed lines' : 'Applied lines');
      return;
    }
    const targets = this.targetSections(['hunk']);
    const at = this.changeInfoAtPoint();
    const ok = await this.gatedConfirm({
      action: reverse ? 'reverse' : undefined,
      prompt: targets.length > 1
        ? `${reverse ? 'Reverse' : 'Apply'} ${targets.length} hunks from ${at?.file ?? ''}`
        : undefined,
      items: targets.length > 1 ? targets.map(() => '') : undefined,
    });
    if (!ok) return;
    if (targets.length >= 1 && targets[0]!.type === 'hunk') {
      for (const t of targets) {
        const v = t.value as { hunk?: { diff: string } };
        if (!v?.hunk) continue;
        const flags = reverse ? ['--reverse'] : [];
        this.ctx.runChecked(['apply', '--whitespace=nowarn', ...flags, '-'], patchForHunk(v.hunk as never));
      }
      await this.refreshCurrentAndStatus();
      this.statusMessage = reverse ? 'Reversed' : 'Applied';
      this.draw();
      return;
    }
    if (at && !reverse) return this.stageAtPoint(false);
    this.statusMessage = 'Nothing to apply at point';
  }

  async discardAtPoint(): Promise<void> {
    // multi-section region discard with plural wording
    const buf = this.buffer;
    if (buf.hasRegion()) {
      const sel = buf.siblingSectionsInRegion();
      if ('sections' in sel && sel.sections.length > 1) {
        const files = sel.sections.map(s => (s.value as { change?: MagitChangeLike }).change?.file ?? '');
        const ok = await this.gatedConfirm({
          action: 'discard',
          prompt: `Discard changes in "${files[0]}"`,
          pluralPrompt: `Discard changes in ${files.length} files`,
          items: files.filter(Boolean),
        });
        if (!ok) return;
        for (const f of files) discardFile(this.ctx, f);
        await this.refreshCurrentAndStatus();
        this.draw();
        return;
      }
    }
    const at = this.changeInfoAtPoint();
    if (!at) { this.statusMessage = 'Nothing at point'; return; }
    if (at.hunkValue && this.hunkAtPoint()) {
      const isUntracked = at.kind === 'untracked';
      const req: ConfirmRequest = isUntracked
        ? { action: 'delete', prompt: `Delete "${at.file}"` }
        : { action: 'discard', prompt: at.hunkValue ? 'Discard hunk' : `Discard unstaged changes in "${at.file}"` };
      const ok = await this.gatedConfirm(req);
      if (!ok) return;
      if (isUntracked) {
        await this.run(() => this.ctx.runChecked(['clean', '-f', '--', at.file]), `Deleted ${at.file}`);
        return;
      }
      const hunk = this.hunkAtPoint()!;
      await this.run(() => discardHunk(this.ctx, patchForHunk(hunk)));
      return;
    }
    const verb = at.kind === 'untracked' ? 'Delete' : 'Discard';
    const action = at.kind === 'untracked' ? 'delete' : 'discard';
    const ok = await this.gatedConfirm({ action, prompt: `${verb} "${at.file}"` });
    if (!ok) return;
    if (at.kind === 'untracked') {
      await this.run(() => this.ctx.runChecked(['clean', '-f', '--', at.file]), `Deleted ${at.file}`);
      return;
    }
    await this.run(() => discardFile(this.ctx, at.file), `Discarded ${at.file}`);
  }

  async resetQuickly(): Promise<void> {
    const at = this.changeInfoAtPoint();
    if (at) await this.run(() => discardFile(this.ctx, at.file), `Checked out ${at.file}`);
    else this.statusMessage = 'Nothing at point';
  }

  async visitAtPoint(): Promise<void> {
    const hash = this.commitAtPoint();
    if (hash) return this.showCommit(hash);
    const at = this.changeInfoAtPoint();
    if (at) return this.showDiff(['diff', '--no-color', '--', at.file], at.file);
  }

  // ---------- secondary buffers ([MAP:views]) ----------
  openViewBuffer(b: MagitBuffer): void {
    b.repoRoot = b.repoRoot || this.repoRoot;
    this.views.open(b);
    this.draw();
  }

  showTextBuffer(title: string, text: string): void {
    const spec: ViewSpec = { mode: 'text', title };
    const name = bufferName(spec, this.repoRoot, new Set());
    const b = new MagitBuffer({ name: 'text', title }, name);
    setTextLines(b, text.split('\n'), title);
    this.openViewBuffer(b);
  }

  showDiff(args: string[], title?: string): void {
    const r = this.ctx.run(args.map(String));
    const spec: ViewSpec = { mode: 'diff', value: title ?? args.join(' ') };
    const b = new MagitBuffer({ name: 'diff', title: title ?? 'Diff' }, bufferName(spec, this.repoRoot, new Set()));
    b.meta.kind = 'diff';
    b.meta.args = args.map(String);
    setTextLines(b, (r.stdout || '(no diff)').split('\n'), 'diff');
    this.openViewBuffer(b);
  }

  showCommit(hash: string): void {
    const full = this.ctx.revParse(hash) ?? hash;
    const r = this.ctx.run(['show', '--no-color', '--format=fuller', '--stat', '--patch', full]);
    this.showTextBuffer(`Commit ${full.slice(0, 7)}`, r.stdout);
  }

  diffDwim(): void {
    const st = this.repo;
    if (st.workingTreeChanges.length > 0) return this.showDiff(['diff', '--no-color'], 'Unstaged');
    if (st.indexChanges.length > 0) return this.showDiff(['diff', '--cached', '--no-color'], 'Staged');
    if (st.unpushedCommits.length > 0) return this.showDiff(['diff', '@{u}..HEAD'].map(String), 'Unpushed');
    this.statusMessage = 'No changes to diff';
  }

  showLog(revArgs: string[]): void {
    const spec: ViewSpec = { mode: 'log', value: revArgs.join(' ') };
    const b = new MagitBuffer({ name: 'log', title: 'Log' }, bufferName(spec, this.repoRoot, new Set()));
    b.meta.kind = 'log';
    b.meta.args = revArgs;
    const r = this.ctx.run(['log', '--oneline', '--decorate', '--no-color', '-n', '300', ...revArgs]);
    setTextLines(b, r.stdout.split('\n'), 'log');
    this.openViewBuffer(b);
  }

  showRefsBuffer(): void {
    const spec: ViewSpec = { mode: 'refs' };
    const b = new MagitBuffer({ name: 'refs', title: 'Refs' }, bufferName(spec, this.repoRoot, new Set()));
    b.meta.kind = 'refs';
    this.fillRefsBuffer(b);
    this.openViewBuffer(b);
  }

  private fillRefsBuffer(b: MagitBuffer): void {
    const head = this.repo.HEAD;
    const root = new Section('root');
    const refsSection = new Section('refs', 'Refs:');
    refsSection.hookName = 'magit-show-refs';
    if (head?.name) refsSection.addLine(`Head: ${head.name}${head.upstream ? ` -> ${head.upstream.remote}/${head.upstream.name}` : ''}`, { style: 'header' });
    for (const br of this.repo.branches) refsSection.addLine(`${br.name === head?.name ? '* ' : '  '}${br.name} (${(br.commit ?? '').slice(0, 7)})`, { value: br });
    for (const r of this.repo.remotes) {
      refsSection.addLine(`remote ${r.name}: ${r.url ?? ''}`, { style: 'header' });
      for (const rb of r.branches) refsSection.addLine(`  ${rb.name}`, { value: rb });
    }
    for (const t of this.repo.tags) refsSection.addLine(`tag: ${t.name} (${(t.commit ?? '').slice(0, 7)})`, { value: t });
    root.addSection(refsSection);
    b.setRoot(root);
    void RefType;
  }

  // ---------- selection helpers (completion contract, [MAP:completion]) ----------
  async pickRef(prompt: string, includeHEAD = false, remotesOnly = false, upstreamFirst = false): Promise<string | undefined> {
    const items: string[] = [];
    if (includeHEAD) items.push('HEAD');
    const ups = this.repo.refs.filter(r => r.type === RefType.RemoteHead).map(r => r.name).sort(alphabetical);
    const locals = this.repo.branches.map(b => b.name).filter(b => b !== this.repo.HEAD?.name).sort(alphabetical);
    const tags = this.repo.tags.map(t => t.name).sort(alphabetical);
    if (upstreamFirst && ups.length) items.push(ups[0]!);
    items.push(...locals);
    if (!remotesOnly) items.push(...tags);
    if (remotesOnly) items.unshift(...ups);
    else items.push(...ups);
    return this.pickFrom(items, prompt);
  }

  async pickBranch(prompt: string): Promise<string | undefined> {
    return this.pickFrom(this.repo.branches.map(b => b.name).sort(alphabetical), prompt);
  }

  async pickRemote(prompt: string): Promise<string | undefined> {
    return this.pickFrom(this.repo.remotes.map(r => r.name).sort(alphabetical), prompt);
  }

  async pickTag(prompt: string): Promise<string | undefined> {
    return this.pickFrom(this.repo.tags.map(t => t.name).sort(alphabetical), prompt);
  }

  async pickFile(prompt: string): Promise<string | undefined> {
    const files = [
      ...this.repo.untrackedFiles.map(c => c.file),
      ...this.repo.workingTreeChanges.map(c => c.file),
      ...this.repo.indexChanges.map(c => c.file),
    ];
    return this.pickFrom([...new Set(files)].sort(alphabetical), prompt);
  }

  async pickCommit(prompt: string): Promise<string | undefined> {
    const hashes = this.repo.log.slice(0, 50).map(c => c.hash);
    const labels = this.repo.log.slice(0, 50).map(c => `${c.hash.slice(0, 7)} ${c.message}`);
    const picked = await this.pickFrom(labels, prompt, { fallbackDefault: labels[0] });
    if (!picked) return undefined;
    return hashes[labels.indexOf(picked)];
  }

  pushRemoteName(): string | undefined {
    const pr = this.repo.HEAD?.pushRemote;
    if (pr?.remote) return pr.remote;
    return this.ctx.config('remote.pushDefault');
  }

  async pickStashIndex(prompt: string): Promise<number | undefined> {
    if (this.repo.stashes.length === 0) { this.statusMessage = 'No stashes'; return undefined; }
    const labels = this.repo.stashes.map(s => `stash@{${s.index}} ${s.message}`);
    const picked = await this.pickFrom(labels, prompt, { fallbackDefault: labels[0] });
    if (!picked) return undefined;
    return this.repo.stashes[labels.indexOf(picked)]!.index;
  }

  // ---------- main loop ----------
  async loop(): Promise<void> {
    while (this.running) {
      this.draw();
      const key = await this.takeKey();
      try {
        await this.handleKey(key);
      } catch (e) {
        this.statusMessage = `error: ${(e as Error).message}`;
      }
    }
  }
}

interface MagitChangeLike { file?: string }

function alphabetical(a: string, b: string): number {
  return a.localeCompare(b);
}

/** Fill a text-ish buffer with styled lines and shared scroll behavior. */
function setTextLines(b: MagitBuffer, lines: string[], kind: string): void {
  const root = new Section('root');
  const body = new Section(kind === 'process' ? 'process' : kind, '', lines);
  for (const line of lines) {
    let style: string | undefined;
    if (/^\+[^+]/.test(line)) style = 'diff-add';
    else if (/^-[^-]/.test(line)) style = 'diff-del';
    else if (/^@@/.test(line)) style = 'diff-hunk';
    else if (/^(commit|Author|Date|Merge|Refs)/.test(line)) style = 'header';
    body.addLine(line, { style });
  }
  root.addSection(body);
  b.setRoot(root);
}

export async function launchTui(repoPath?: string): Promise<void> {
  const fs = await import('fs');
  const path = await import('path');
  let dir = path.resolve(repoPath ?? process.cwd());
  while (!fs.existsSync(path.join(dir, '.git'))) {
    const parent = path.dirname(dir);
    if (parent === dir) { console.error('fatal: not a git repository'); process.exit(1); }
    dir = parent;
  }
  const app = new TuiApp(dir);
  await app.refresh();
  if (process.stdout.isTTY) {
    process.stdout.write(ALT_SCREEN + HIDE_CURSOR);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
  }
  process.stdout.on('resize', () => app.resize());
  try {
    await app.loop();
  } finally {
    if (process.stdout.isTTY) {
      process.stdout.write(SHOW_CURSOR + NORMAL_SCREEN + '\x1b[0m');
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
    }
  }
}
