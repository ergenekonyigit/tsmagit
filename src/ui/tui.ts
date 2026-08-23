// New-generation TUI: screen-based renderer + section tree + transient popups.
// This module wires the magit menu map, the status view and the git layer
// together into the interactive application (port of magit-mode).
import * as readline from 'readline';
import { Screen } from './screen';
import { MagitBuffer } from './bufferModel';
import { Section } from './section';
import { parseKeySequence, keyId } from '../util/keys';
import { TransientEngine } from '../transient/engine';
import { buildDispatch } from '../transient/menus';
import { internalMagitStatus } from '../git/status';
import { MagitRepository, ChangeStatus, Commit, RefType } from '../git/models';
import { buildStatusSections } from '../buffers/statusView';
import { GitContext } from '../commands/context';
import {
  stageFile, unstageFile, stageAll as stageAllOp, unstageAll as unstageAllOp,
  discardFile, stageHunk, unstageHunk, discardHunk, patchForHunk, patchForChange,
} from '../commands/apply';
import { runCommit, extendCommit, instantFixup, instantSquash } from '../commands/commit';
import * as branchCmds from '../commands/branch';
import * as seqCmds from '../commands/sequence';

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const ALT_SCREEN = '\x1b[?1049h';
const NORMAL_SCREEN = '\x1b[?1049l';

type Mode = 'status' | 'text';

interface OverlayState {
  kind: 'menu' | 'prompt' | 'confirm';
  lines?: string[];
  prompt?: string;
  buffer?: string;
}

export class TuiApp {
  screen!: Screen;
  repo!: MagitRepository;
  buffer = new MagitBuffer({ name: 'status', title: 'Magit' }, '*magit*');
  ctx: GitContext;
  running = true;
  statusMessage = '';
  overlay: OverlayState | undefined;
  transient: TransientEngine;
  private rl: readline.Interface;
  private keyQueue: Array<((ev: string) => void)> = [];
  private rawBuffer: string[] = [];

  constructor(public repoRoot: string) {
    this.ctx = new GitContext(repoRoot);
    this.rl = readline.createInterface({ input: process.stdin, terminal: false });
    this.rl.close(); // we read stdin manually
    this.transient = new TransientEngine(buildDispatch(), {
      execute: (cmd, args) => this.execCommand(cmd, args),
      readInput: async (prompt, def) => this.prompt(prompt, def),
      exit: () => { this.overlay = undefined; },
      refresh: () => this.refresh(),
    });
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

  private takeKey(): Promise<string> {
    const queued = this.rawBuffer.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise(resolve => {
      this.keyQueue.push(resolve);
      this.pumpStdin();
    });
  }

  // ---------- lifecycle ----------
  async start(): Promise<void> {
    await this.refresh();
    if (process.stdout.isTTY) {
      process.stdout.write(ALT_SCREEN + HIDE_CURSOR);
      if (process.stdin.isTTY) process.stdin.setRawMode(true);
    }
    process.stdout.on('resize', () => this.resize());
    try {
      while (this.running) {
        this.draw();
        const key = await this.takeKey();
        await this.handleKey(key);
      }
    } finally {
      if (process.stdout.isTTY) {
        process.stdout.write(SHOW_CURSOR + NORMAL_SCREEN + '\x1b[0m');
        if (process.stdin.isTTY) process.stdin.setRawMode(false);
      }
    }
  }

  resize(): void {
    this.screen?.resize(process.stdout.columns ?? 80, process.stdout.rows ?? 24);
    this.draw();
  }

  async refresh(): Promise<void> {
    try {
      this.repo = await internalMagitStatus(this.repoRoot);
      this.rebuildBuffer();
    } catch (e) {
      this.statusMessage = `refresh error: ${(e as Error).message}`;
    }
  }

  private rebuildBuffer(): void {
    const built = buildStatusSections(this.repo)[0];
    const root = new Section('root');
    root.children.push(...(built?.children ?? []));
    this.buffer.setRoot(root);
    if (this.buffer.cursor >= this.buffer.rows.length) this.buffer.cursor = Math.max(0, this.buffer.rows.length - 1);
  }

  // ---------- rendering ----------
  draw(): void {
    const cols = process.stdout.columns ?? 80;
    const rows = process.stdout.rows ?? 24;
    if (!this.screen || this.screen.cols !== cols || this.screen.rows !== rows) {
      this.screen = new Screen(cols, rows);
    }
    const s = this.screen;
    s.clear();
    // buffer content
    this.buffer.paint(s, 0, rows - 1);
    // header line
    const title = ` ${this.buffer.name} — tsmagit (g=refresh ?=help q=quit) `;
    s.writeLine(rows - 2, 0, title.slice(0, cols), { attrs: ['inverse'] });
    // status line
    let status = this.statusMessage;
    if (this.transient.active && this.transient.statusMessage) status = this.transient.statusMessage;
    s.writeLine(rows - 1, 0, (status || '').slice(0, cols), { fg: 'bright-black' });
    // transient popup overlay
    if (this.transient.active && this.currentOverlayLines().length === 0) {
      this.drawTransientPopup(s, rows, cols);
    }
    if (this.overlay?.kind === 'menu' && this.overlay.lines) {
      this.drawBoxed(s, this.overlay.lines, rows, cols);
    }
    if (this.overlay?.kind === 'prompt') {
      const line = `${this.overlay.prompt}: ${this.overlay.buffer ?? ''}_`;
      s.writeLine(rows - 1, 0, line.slice(0, cols), { attrs: ['bold'] });
    }
    if (this.overlay?.kind === 'confirm') {
      s.writeLine(rows - 1, 0, `${this.overlay.prompt} (y/n)`.slice(0, cols), { attrs: ['bold'], fg: 'yellow' });
    }
    process.stdout.write(s.flush());
  }

  currentOverlayLines(): string[] { return this.overlay?.lines ?? []; }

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

  /** Draw whichever surface is current (status buffer or text viewer). */
  drawCurrent(): void {
    if (this.mode === 'text' && this.textViewer) this.drawTextViewer();
    else this.draw();
  }

  // ---------- key handling ----------
  private busy = false;
  private queuedKey: string | undefined;
  async handleKey(id: string): Promise<void> {
    // overlays first
    if (this.overlay?.kind === 'prompt') { this.handlePromptKey(id); return; }
    if (this.overlay?.kind === 'confirm') { await this.handleConfirmKey(id); return; }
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
    if (this.overlay?.kind === 'menu' && this.overlay.lines) { /* pick menus handled inline */ }

    switch (id) {
      case 'q': this.running = false; return;
      case '?': this.transient.open('dispatch'); return;
      case 'g': await this.refresh(); this.statusMessage = 'Refreshed'; return;
      // navigation
      case '<down>': case 'j': case 'C-n': this.buffer.moveCursor(1); return;
      case '<up>': case 'C-p': this.buffer.moveCursor(-1); return;
      case '<prior>': this.buffer.moveCursor(-(this.visibleRows() - 2)); return;
      case '<next>': case ' ': this.buffer.moveCursor(this.visibleRows() - 2); return;
      case '<home>': case 'p': this.buffer.cursor = 0; return;
      case '<end>': case 'G': this.buffer.cursor = this.buffer.height - 1; return;
      // section toggle / collapse
      case 'TAB': {
        const row = this.buffer.currentRow();
        if (row && !row.section.isRoot) { row.section.hidden = !row.section.hidden; this.buffer.refreshRows(); }
        return;
      }
      // core dwim keys (same as dispatch)
      case 's': return this.stageAtPoint(false);
      case 'S': await this.run(() => stageAllOp(this.ctx), 'Staged all'); return;
      case 'u': return this.stageAtPoint(true);
      case 'U': await this.run(() => unstageAllOp(this.ctx), 'Unstaged all'); return;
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
      case 'y': return this.showRefsBuffer();
      case 'RET': return this.visitAtPoint();
      default:
        return;
    }
  }

  visibleRows(): number { return (process.stdout.rows ?? 24) - 2; }

  // ---------- prompt/confirm primitives ----------
  ask(prompt: string): void {
    this.overlay = { kind: 'prompt', prompt, buffer: '' };
  }

  handlePromptKey(id: string): void {
    const ov = this.overlay!;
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

  private confirmResolver?: (v: boolean) => void;

  async handleConfirmKey(id: string): Promise<void> {
    const yes = id === 'y' || id === 'Y' || id === 'RET';
    const no = id === 'n' || id === 'N' || id === 'ESC';
    if (!yes && !no) return;
    this.overlay = undefined;
    this.confirmResolver?.(yes);
  }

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

  /** Execute a transient command by id (the big switchboard). */
  async execCommand(cmd: string, args: string[]): Promise<void> {
    const ctx = this.ctx;
    const argStr = args.filter(a => a.startsWith('-'));
    switch (cmd) {
      // staging family
      case 'stage': return this.stageAtPoint(false);
      case 'unstage': return this.stageAtPoint(true);
      case 'stage-all': await this.run(() => stageAllOp(ctx), 'Staged all'); return;
      case 'unstage-all': await this.run(() => unstageAllOp(ctx), 'Unstaged all'); return;
      case 'discard': return this.discardAtPoint();
      case 'refresh': await this.refresh(); return;
      case 'quit': this.running = false; return;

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
      case 'branch-checkout': {
        const ref = await this.pickRef('Checkout');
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
        if (b) await this.run(async () => {
          const r = branchCmds.branchDelete(ctx, b);
          if (r !== 0) throw new Error('delete failed (use force via b k again after unmerged commits handled)');
        });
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

      // remote family
      case 'remote-add': {
        const name = await this.prompt('Remote name');
        const url = name ? await this.prompt('URL') : '';
        if (name && url) await this.run(() => branchCmds.remoteAdd(ctx, name, url), `Added ${name}`);
        return;
      }
      case 'remote-remove': {
        const r = await this.pickRemote('Remove remote');
        if (r) await this.run(() => branchCmds.remoteRemove(ctx, r));
        return;
      }
      case 'remote-rename': {
        const r = await this.pickRemote('Rename remote');
        const n = r ? await this.prompt('New name') : '';
        if (r && n) await this.run(() => branchCmds.remoteRename(ctx, r, n));
        return;
      }
      case 'remote-set-url': {
        const r = await this.pickRemote('Remote');
        const url = r ? await this.prompt('New URL') : '';
        if (r && url) await this.run(() => branchCmds.remoteSetUrl(ctx, r, url));
        return;
      }
      case 'remote-prune': {
        const r = await this.pickRemote('Prune remote');
        if (r) await this.run(() => branchCmds.remotePrune(ctx, r), 'Pruned');
        return;
      }

      // fetch/pull/push
      case 'fetch-upstream': await this.runFetch(['fetch', ...argStr]); return;
      case 'fetch-pushremote': await this.runFetch(['fetch']); return;
      case 'fetch-other': {
        const r = await this.pickRemote('Fetch from');
        if (r) await this.runFetch(['fetch', r]);
        return;
      }
      case 'fetch-all': await this.run(() => branchCmds.fetchAll(ctx), 'Fetched all'); return;
      case 'fetch-all-no-prune': await this.run(() => branchCmds.fetchAll(ctx, false)); return;
      case 'fetch-all-prune': await this.run(() => branchCmds.fetchAll(ctx, true), 'Fetched+pruned'); return;
      case 'fetch-branch': {
        const remote = await this.pickRemote('From remote');
        const br = remote ? await this.prompt('Branch on remote') : '';
        if (remote && br) await this.run(() => ctx.run(['fetch', remote, br]));
        return;
      }
      case 'fetch-refspec': {
        const remote = await this.pickRemote('Remote');
        const spec = remote ? await this.prompt('Refspec') : '';
        if (remote && spec) await this.run(() => ctx.run(['fetch', remote, spec]));
        return;
      }
      case 'pull-upstream': await this.run(() => branchCmds.pullUpstream(ctx), 'Pulled'); return;
      case 'pull-pushremote': await this.runPull(); return;
      case 'pull-other': {
        const where = await this.pickRef('Pull from');
        if (where) await this.run(() => branchCmds.pullFrom(ctx, where));
        return;
      }
      case 'push-upstream': await this.run(() => branchCmds.pushUpstream(ctx, argStr), 'Pushed'); return;
      case 'push-pushremote': {
        const remote = this.pushRemoteName() ?? (await this.pickRemote('Push to'));
        const br = this.repo.HEAD?.name;
        if (remote && br) await this.run(() => branchCmds.pushTo(ctx, remote, br, argStr), `Pushed to ${remote}`);
        return;
      }
      case 'push-other': {
        const remote = await this.pickRemote('Push to remote');
        const br = this.repo.HEAD?.name;
        if (remote && br) await this.run(() => branchCmds.pushTo(ctx, remote, br, [...argStr, '--set-upstream']), `Pushed ${br}`);
        return;
      }
      case 'push-other-branch': {
        const remote = await this.pickRemote('Remote');
        const local = remote ? await this.pickBranch('Local branch') : '';
        if (remote && local) await this.run(() => branchCmds.pushTo(ctx, remote, local, argStr));
        return;
      }
      case 'push-refspecs': {
        const remote = await this.pickRemote('Remote');
        const specs = remote ? await this.prompt('Refspecs (comma sep)') : '';
        if (remote && specs) await this.run(() => ctx.run(['push', ...argStr, remote, ...specs.split(',').map(x => x.trim())]));
        return;
      }
      case 'push-matching': await this.run(() => ctx.run(['push', ...argStr, '--matching'])); return;
      case 'push-tags': await this.run(() => branchCmds.pushTags(ctx), 'Tags pushed'); return;
      case 'push-tag': {
        const tag = await this.pickTag('Push tag');
        if (tag) await this.run(() => branchCmds.pushTag(ctx, tag));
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

      // stash family
      case 'stash-both': {
        const msg = await this.prompt('Stash message (optional)');
        await this.run(() => branchCmds.stashPush(ctx, msg || undefined, ['-u']) , 'Stashed');
        return;
      }
      case 'stash-index': await this.run(() => branchCmds.stashPush(ctx, undefined, ['--keep-index']), 'Stashed index'); return;
      case 'stash-worktree': await this.run(() => branchCmds.stashPush(ctx, undefined, ['--keep-index']), 'Stashed worktree'); return;
      case 'stash-keep-index': await this.run(() => branchCmds.stashPush(ctx, undefined, ['--keep-index'])); return;
      case 'stash-push': {
        const paths = await this.pickFile('Stash path (empty=all)');
        await this.run(() => branchCmds.stashPush(ctx, undefined, paths ? ['--', paths] : []));
        return;
      }
      case 'snapshot-both': case 'snapshot-index': case 'snapshot-worktree': {
        await this.run(() => branchCmds.stashPush(ctx, 'snapshot', ['-u']));
        return;
      }
      case 'stash-pop': { const i = await this.pickStashIndex('Pop stash'); if (i !== undefined) await this.run(() => branchCmds.stashPop(ctx, i), 'Popped'); return; }
      case 'stash-apply': { const i = await this.pickStashIndex('Apply stash'); if (i !== undefined) await this.run(() => branchCmds.stashApply(ctx, i), 'Applied'); return; }
      case 'stash-drop': { const i = await this.pickStashIndex('Drop stash'); if (i !== undefined) await this.run(() => branchCmds.stashDrop(ctx, i), 'Dropped'); return; }
      case 'stash-list': return this.showTextBuffer('Stashes', ctx.run(['stash', 'list']).stdout || '(none)');
      case 'stash-show': { const i = await this.pickStashIndex('Show stash'); if (i !== undefined) return this.showTextBuffer(`stash@{${i}}`, ctx.run(['stash', 'show', '-p', `stash@{${i}}`]).stdout); return; }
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
        const ref = await this.pickRef('Merge from');
        if (ref) await this.runMerge(ref, args);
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
      case 'merge-abort': await this.run(() => seqCmds.mergeAbort(ctx), 'Merge aborted'); return;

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
      case 'rebase-abort': await this.run(() => seqCmds.rebaseAbort(ctx), 'Rebase aborted'); return;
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
      case 'sequencer-abort': await this.run(() => seqCmds.sequencerAbort(ctx), 'Sequence aborted'); return;

      // reset family
      case 'reset-mixed': case 'reset-soft': case 'reset-hard': case 'reset-keep': {
        const mode = cmd.split('-')[1] as 'mixed' | 'soft' | 'hard' | 'keep';
        const to = await this.pickRef(`Reset --${mode} to`, true);
        if (to) {
          if (mode === 'hard') {
            const ok = await this.confirm(`Hard reset to ${to}? Uncommitted changes lost`);
            if (!ok) return;
          }
          await this.run(() => seqCmds.resetTo(ctx, to, mode), `Reset ${mode} to ${to}`);
        }
        return;
      }
      case 'reset-index-to': {
        const to = await this.pickRef('Reset index to', true);
        if (to) await this.run(() => seqCmds.resetIndex(ctx, to));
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
        if (t) await this.run(() => branchCmds.tagDelete(ctx, [t]), `Deleted ${t}`);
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
          // If the ref is a local branch not checked out anywhere, link it; otherwise -b
          const isBranch = this.repo.branches.some(br => br.name === b);
          const args = isBranch ? ['worktree', 'add', dir, b] : ['worktree', 'add', '-b', b, dir];
          await this.run(() => ctx.runChecked(args), `Worktree at ${dir}`);
        }
        return;
      }
      case 'worktree-move': {
        const list = ctx.run(['worktree', '--porcelain', 'list']).stdout.split('\n').filter(l => l.startsWith('worktree')).map(l => l.slice(9));
        const wt = await this.pickFrom(list, 'Move which worktree');
        const dest = wt ? await this.prompt('New location') : '';
        if (wt && dest) await this.run(() => ctx.runChecked(['worktree', 'move', wt, dest]));
        return;
      }
      case 'worktree-delete': {
        const list = ctx.run(['worktree', '--porcelain', 'list']).stdout.split('\n').filter(l => l.startsWith('worktree')).map(l => l.slice(9));
        const wt = await this.pickFrom(list, 'Delete which worktree');
        if (wt) await this.run(() => ctx.runChecked(['worktree', 'remove', wt]));
        return;
      }
      case 'worktree-status': return this.showTextBuffer('Worktrees', ctx.run(['worktree', 'list']).stdout);

      // bisect
      case 'bisect-start': await this.run(() => seqCmds.bisectStart(ctx)); return;
      case 'bisect-bad': await this.run(() => seqCmds.bisectMark(ctx, 'bad'), 'bad'); return;
      case 'bisect-good': await this.run(() => seqCmds.bisectMark(ctx, 'good'), 'good'); return;
      case 'bisect-skip': await this.run(() => seqCmds.bisectMark(ctx, 'skip'), 'skip'); return;
      case 'bisect-reset': await this.run(() => seqCmds.bisectReset(ctx), 'Bisect reset'); return;
      case 'bisect-log': return this.showTextBuffer('Bisect log', seqCmds.bisectLog(ctx));

      // run (!)
      case 'git-command-topdir': {
        const cmdline = await this.prompt('git args (in repo root)');
        if (cmdline) await this.run(() => ctx.run(cmdline.split(/\s+/)));
        return;
      }
      case 'shell-command-topdir': {
        const cmdline = await this.prompt('shell command (in repo root)');
        if (cmdline) await this.suspendShell(cmdline);
        return;
      }
      case 'shell-command-cwd': {
        const cmdline = await this.prompt('shell command (cwd)');
        if (cmdline) await this.suspendShell(cmdline);
        return;
      }

      // clone & init & misc
      case 'clone': {
        const url = await this.prompt('Clone URL');
        if (url) await this.run(() => ctx.shell(`git clone ${url} .`));
        return;
      }
      case 'init': {
        const ok = await this.confirm(`git init in ${ctx.repoRoot}?`);
        if (ok) await this.run(() => ctx.run(['init']));
        return;
      }
      default:
        this.statusMessage = `command not implemented yet: ${cmd}`;
        return;
    }
  }

  private async runFetch(args: string[]): Promise<void> {
    await this.run(() => this.ctx.run(args), 'Fetched');
  }
  private async runPull(): Promise<void> {
    await this.run(() => this.ctx.run(['pull']), 'Pulled');
  }
  private async runMerge(ref: string, extra: string[]): Promise<void> {
    await this.run(() => this.ctx.run(['merge', ...extra, ref]), `Merged ${ref}`);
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
    // walk up sections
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
    // fallback: parse text like "modified   foo"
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

  async stageAtPoint(unstage: boolean): Promise<void> {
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

  async discardAtPoint(): Promise<void> {
    const at = this.changeInfoAtPoint();
    if (!at) { this.statusMessage = 'Nothing at point'; return; }
    const label = at.hunkValue ? `hunk in ${at.file}` : at.file;
    const ok = await this.confirm(`Discard ${label}?`);
    if (!ok) { this.statusMessage = 'Discard aborted'; return; }
    if (at.hunkValue && this.hunkAtPoint()) {
      const hunk = this.hunkAtPoint()!;
      await this.run(() => discardHunk(this.ctx, patchForHunk(hunk)));
      return;
    }
    await this.run(() => discardFile(this.ctx, at.file), `Discarded ${label}`);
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

  // ---------- secondary buffers ----------
  showTextBuffer(title: string, text: string): void {
    const lines = text.split('\n');
    this.textViewer = { title, lines, top: 0 };
    this.mode = 'text';
    this.drawTextViewer();
  }

  textViewer: { title: string; lines: string[]; top: number } | undefined;
  mode: Mode = 'status';

  drawTextViewer(): void {
    const cols = process.stdout.columns ?? 80;
    const rows = process.stdout.rows ?? 24;
    if (!this.screen) this.screen = new Screen(cols, rows);
    const s = this.screen;
    s.clear();
    const tv = this.textViewer!;
    const view = tv.lines.slice(tv.top, tv.top + rows - 2);
    s.writeLine(0, 0, ` ${tv.title} `, { attrs: ['inverse'] });
    view.forEach((l, i) => this.paintDiffLine(s, 1 + i, l));
    s.writeLine(rows - 1, 0, ' j/k scroll  g top  G bottom  q back'.slice(0, cols), { fg: 'bright-black' });
    process.stdout.write(s.flush());
  }

  paintDiffLine(s: Screen, rowIdx: number, line: string): void {
    let style: Parameters<Screen['writeLine']>[3];
    if (/^\+[^+]/.test(line) || line === '+++') style = { fg: 'green' };
    else if (/^-[^-]/.test(line) || line === '---') style = { fg: 'red' };
    else if (/^@@/.test(line)) style = { fg: 'cyan' };
    else if (/^(commit|Author|Date|Merge)/.test(line)) style = { attrs: ['bold'] };
    s.writeLine(rowIdx, 0, line, style);
  }

  async handleTextViewerKeys(id: string): Promise<boolean> {
    const tv = this.textViewer!;
    const rows = (process.stdout.rows ?? 24) - 2;
    switch (id) {
      case 'q': case 'ESC': case 'RET': this.mode = 'status'; this.textViewer = undefined; this.draw(); return true;
      case 'j': case '<down>': tv.top = Math.min(tv.top + 1, Math.max(0, tv.lines.length - rows + 1)); this.drawTextViewer(); return true;
      case 'k': case '<up>': tv.top = Math.max(0, tv.top - 1); this.drawTextViewer(); return true;
      case '<next>': case ' ': tv.top = Math.min(tv.top + rows - 2, Math.max(0, tv.lines.length - rows + 1)); this.drawTextViewer(); return true;
      case '<prior>': tv.top = Math.max(0, tv.top - (rows - 2)); this.drawTextViewer(); return true;
      case 'g': case '<home>': tv.top = 0; this.drawTextViewer(); return true;
      case 'G': case '<end>': tv.top = Math.max(0, tv.lines.length - rows + 1); this.drawTextViewer(); return true;
    }
    return false;
  }

  showDiff(args: string[], title?: string): void {
    const r = this.ctx.run(args.map(String));
    const text = r.stdout || '(no diff)';
    this.showTextBuffer(title ?? 'Diff', text);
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
    if (st.unpushedCommits.length > 0) return this.showDiff(['diff', `@{u}..HEAD`].map(String), 'Unpushed');
    this.statusMessage = 'No changes to diff';
  }

  showLog(revArgs: string[]): void {
    const r = this.ctx.run(['log', '--oneline', '--decorate', '--no-color', '-n', '300', ...revArgs]);
    this.showTextBuffer('Log', r.stdout);
  }

  showRefsBuffer(): void {
    const head = this.repo.HEAD;
    const lines: string[] = [];
    if (head?.name) lines.push(`Head: ${head.name}${head.upstream ? ` -> ${head.upstream.remote}/${head.upstream.name}` : ''}`);
    for (const b of this.repo.branches) lines.push(`${b.name === head?.name ? '* ' : '  '}${b.name} (${(b.commit ?? '').slice(0, 7)})`);
    for (const r of this.repo.remotes) {
      lines.push(`remote ${r.name}: ${r.url ?? ''}`);
      for (const rb of r.branches) lines.push(`  ${rb.name}`);
    }
    for (const t of this.repo.tags) lines.push(`tag: ${t.name} (${(t.commit ?? '').slice(0, 7)})`);
    void RefType;
    this.showTextBuffer('Refs', lines.join('\n'));
  }

  // ---------- selection helpers (simple pick lists rendered as overlay) ----------
  async pickFrom(items: string[], prompt: string): Promise<string | undefined> {
    if (items.length === 0) { this.statusMessage = prompt + ': nothing to choose'; return undefined; }
    const lines = [prompt, ...items.map((it, i) => `${String.fromCharCode(97 + i % 26)} ${it}`)];
    this.overlay = { kind: 'menu', lines };
    while (true) {
      this.draw();
      const key = await this.takeKey();
      if (key === 'ESC' || key === 'q') { this.overlay = undefined; return undefined; }
      const idx = key.length === 1 ? items.findIndex((_, i) => String.fromCharCode(97 + i % 26) === key) : -1;
      if (idx >= 0) { this.overlay = undefined; return items[idx]; }
    }
  }

  async pickRef(prompt: string, includeHEAD = false, remotesOnly = false, upstreamFirst = false): Promise<string | undefined> {
    const items: string[] = [];
    if (includeHEAD) items.push('HEAD');
    const ups = this.repo.refs.filter(r => r.type === RefType.RemoteHead).map(r => r.name);
    const locals = this.repo.branches.map(b => b.name).filter(b => b !== this.repo.HEAD?.name);
    const tags = this.repo.tags.map(t => t.name);
    if (upstreamFirst && ups.length) items.push(ups[0]!);
    items.push(...locals);
    if (!remotesOnly) items.push(...tags);
    if (remotesOnly) items.unshift(...ups);
    else items.push(...ups);
    return this.pickFrom(items, prompt);
  }

  async pickBranch(prompt: string): Promise<string | undefined> {
    const locals = this.repo.branches.map(b => b.name);
    return this.pickFrom(locals, prompt);
  }

  async pickRemote(prompt: string): Promise<string | undefined> {
    return this.pickFrom(this.repo.remotes.map(r => r.name), prompt);
  }

  async pickTag(prompt: string): Promise<string | undefined> {
    return this.pickFrom(this.repo.tags.map(t => t.name), prompt);
  }

  async pickFile(prompt: string): Promise<string | undefined> {
    const files = [
      ...this.repo.untrackedFiles.map(c => c.file),
      ...this.repo.workingTreeChanges.map(c => c.file),
      ...this.repo.indexChanges.map(c => c.file),
    ];
    return this.pickFrom([...new Set(files)], prompt);
  }

  async pickCommit(prompt: string): Promise<string | undefined> {
    const hashes = this.repo.log.slice(0, 50).map(c => c.hash);
    const labels = this.repo.log.slice(0, 50).map(c => `${c.hash.slice(0, 7)} ${c.message}`);
    const picked = await this.pickFrom(labels, prompt);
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
    const picked = await this.pickFrom(labels, prompt);
    if (!picked) return undefined;
    return this.repo.stashes[labels.indexOf(picked)]!.index;
  }

  // ---------- main loop ----------
  async loop(): Promise<void> {
    while (this.running) {
      if (this.mode === 'text' && this.textViewer) {
        this.drawTextViewer();
      } else {
        this.draw();
      }
      const key = await this.takeKey();
      if (this.mode === 'text' && this.textViewer) {
        await this.handleTextViewerKeys(key);
        continue;
      }
      await this.handleKey(key);
    }
  }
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
