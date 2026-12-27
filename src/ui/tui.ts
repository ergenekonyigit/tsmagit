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
  SectionKeymapRegistry } from './section';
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
  keepUnmergedSide, rebuildConflictFromStages,
} from '../commands/apply';
import { runCommit, extendCommit, instantFixup, instantSquash, squashPickArgs } from '../commands/commit';
import * as branchCmds from '../commands/branch';
import * as seqCmds from '../commands/sequence';
import * as remoteNet from '../git/remote';
import * as patchOps from '../git/patches';
import { resolveEditorCommand, runEditorOnFile, editorBinaryExists, EDITOR_HINT } from '../git/editor';
import { snapshotStash, applyStashLadder, stashIndexOnly, stashWorktreeOnly, mergeInProgress as stashMergeGuard, unmergedFiles } from '../git/stash';
import * as misc from '../commands/miscellaneous';
import * as wipOps from '../git/wip';
import * as tagOps from '../git/tag';
import * as clipboard from '../util/clipboard';
import { computeRebaseRelations, RelationEntry, SequenceFace } from '../git/rebaseInfo';
import { ViewStack, bufferName, ViewSpec } from './views';
import { setShowChildCount } from './bufferModel';
import { ProcessLog, spawnLogged, scanErrorSummary, shouldLogInvocation,
  buildProcessSections, entryHeading, exitFace, relativeCwd, ProcessEntry } from '../git/processLog';
import { findRepoRoot } from '../git/runner';
import { gitMetadataPath, metadataExists } from '../git/repositoryPaths';
import { defaultConfirmConfig, ConfirmConfig, ConfirmRequest, confirmAction } from './confirm';
import { CompletingReadOpts, CompletionState, initCompletion, completionKey, renderCompletion } from './completion';
import {
  fetchLogEntries, fetchGraphPrefixes, buildLogSections, LogEntry,
  defaultMargin, MarginOpts, marginText,
  fetchReflog, buildReflogSections,
  fetchCherries, buildCherrySections,
} from '../buffers/logView';
import {
  parseDiffText, buildDiffSections, DiffType, ParsedFile,
} from '../buffers/diffView';
import {
  buildRefsSections, RefsOpts, discoverRepositories, buildRepoListEntries,
  buildRepoListSection, sortRepoEntries, RepoListEntry,
} from '../buffers/refsView';
import { parseBlamePorcelain, buildBlameSections, BlameKind, BlameStyle } from '../buffers/blameView';
import { sparseEnabledP } from '../git/sparse';
import { mergingP as notesMergingP } from '../git/notes';
import * as submoduleOps from '../git/submodule';
import type { StatusViewOptions } from '../buffers/statusView';

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const ALT_SCREEN = '\x1b[?1049h';
const NORMAL_SCREEN = '\x1b[?1049l';

type OverlayState =
  | { kind: 'menu'; lines: string[] }
  | { kind: 'prompt'; prompt: string; buffer: string; /** prefill replaced by the first typed key (M4 review #5 ruling). */ prefilled?: boolean; history?: string[]; historyIndex?: number; draft?: string }
  | { kind: 'confirm'; prompt: string }
  | { kind: 'typed'; prompt: string; buffer: string }
  | { kind: 'completion'; opts: CompletingReadOpts; state: CompletionState };

/** Session-wide default refresh args per buffer family (L s / D s). */
interface RefreshDefaults {
  log: string[];
  diff: string[];
}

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
  verboseRefresh = false;
  variables = new Map<string, string>();
  private rl: readline.Interface;
  private keyQueue: Array<((ev: string) => void)> = [];
  private rawBuffer: string[] = [];
  /** Pending C-u presses (C-u q / C-u C-u q stack semantics). */
  prefixCus = 0;
  private processIndicator?: { text: string; failed: boolean };
  /** Async kill bookkeeping for two-stage k on process entries. */
  private killedChildren = new Map<number, { child?: import('child_process').ChildProcess; sigint: boolean }>();
  /** Session default refresh arguments (magit-*-default-arguments analogs). */
  refreshDefaults: RefreshDefaults = { log: [], diff: [] };
  /** Status buffer layout knobs (Status Options row). */
  statusOpts: Required<Pick<StatusViewOptions, 'fileLimit' | 'logSectionCount'>> & { showModules: boolean; untrackedFiles?: 'no' | 'normal' | 'all' } = {
    fileLimit: 0, logSectionCount: 10, showModules: true,
  };
  /** Pending selection-log consumer (Select from Log row). */
  private logSelect?: { resolve: (hash: string | undefined) => void; cancel: () => void };
  /** Two-step C-c <key> prefix state for mode-local bindings. */
  private pendingCc = false;
  /** Prefix arg of the command currently dispatching (C-u semantics). */
  lastCus = 0;
  /** One-shot advice hints (Resolving Conflicts diff3 recommendation). */
  private diff3HintShown = false;
  /** Repository-list rows kept between rebuilds (marks + sort). */
  repoListEntries: RepoListEntry[] = [];
  repoSortColumn = 1;
  repoSortAscending = true;
  /** Foreign (non-hub) status views cache keyed by repo root. */
  private foreignRepoCache = new Map<string, import('../git/models').MagitRepository>();
  /** Scope remote for the M C configure popup variables. */
  private remoteConfigureScope?: string;
  /** Pending C-x prefix state for C-x C-w (save diff as patch). */
  private pendingCx = false;
  /** Status command prefix (`C-x g`, `C-x p`). */
  private pendingStatusCx = false;
  /** Section handlers belong to this app session, never to a process-global registry. */
  private readonly sectionKeymaps = new SectionKeymapRegistry();
  /** Lets the transient engine distinguish command-owned refreshes from its fallback. */
  private transientCommandActive = false;
  private transientCommandRefreshed = false;
  /** Serializes the short-lived repository-context swaps used by foreign views. */
  private repositoryContextTail: Promise<void> = Promise.resolve();

  constructor(public repoRoot: string, /** Directory the app was launched from; `! p`/`! S` run here. */
              private startCwd: string = process.cwd()) {
    this.ctx = new GitContext(repoRoot);
    this.rl = readline.createInterface({ input: process.stdin, terminal: false });
    this.rl.close(); // we read stdin manually
    const statusBuffer = new MagitBuffer({ name: 'status', title: 'Magit' }, '*magit*');
    statusBuffer.repoRoot = repoRoot;
    this.views = new ViewStack(statusBuffer);
    this.transient = new TransientEngine(() => buildDispatch(this.transientEnv()), {
      execute: async (cmd, args) => {
        this.transientCommandActive = true;
        this.transientCommandRefreshed = false;
        try {
          await this.execCommand(cmd, args);
          return { refreshed: this.transientCommandRefreshed };
        } finally {
          this.transientCommandActive = false;
        }
      },
      readInput: async (prompt, def, history) => this.prompt(prompt, def, history),
      loadState: (menu, pool) => {
        const key = this.transientConfigKey(menu, pool);
        const value = this.ctx.config(key);
        return value === undefined ? undefined : value.split(/\s+/).filter(Boolean);
      },
      saveState: (menu, pool, args) => {
        this.ctx.setConfig(this.transientConfigKey(menu, pool), args.join(' '));
      },
      loadHistory: (menu, pool, arg) => {
        const value = this.ctx.config(this.transientHistoryKey(menu, pool, arg));
        if (!value) return [];
        try {
          const parsed: unknown = JSON.parse(value);
          return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
        } catch {
          return value.split('\x1f').filter(Boolean);
        }
      },
      saveHistory: (menu, pool, arg, history) => {
        this.ctx.setConfig(this.transientHistoryKey(menu, pool, arg), JSON.stringify(history.slice(0, 20)));
      },
      exit: () => { this.overlay = undefined; },
      refresh: () => this.refresh(),
    });
    this.loadConfigKnobs();
    this.wireInvocationLogging();
    this.registerSectionKeymaps();
  }

  /** Per-type section keymaps (magit-TYPE-section-map analog). */
  private registerSectionKeymaps(): void {
    this.sectionKeymaps.define('process', {
      k: () => void this.killProcessAtPoint(),
    });
    this.sectionKeymaps.define('stashes', {
      RET: ({ row }) => {
        const st = row.value as { index?: number } | undefined;
        if (st && typeof st.index === 'number') {
          this.showTextBuffer(`stash@{${st.index}}`, this.ctx.run(['stash', 'show', '-p', `stash@{${st.index}}`]).stdout);
        }
      },
    });
    // Select from Log lives in the mode layer (two-step C-c sequences)
    // module overview: RET visits the submodule's status
    this.sectionKeymaps.define('module', {
      RET: ({ row }) => {
        const m = row.value as { path?: string } | undefined;
        if (m?.path) void this.visitSubmodule(m.path);
      },
    });
    // Modules overview container: RET lists the populated modules
    this.sectionKeymaps.define('modules', {
      RET: () => void this.execCommand('list-submodules', []),
    });
    // worktree sections (magit-insert-worktrees analog): RET visits status
    this.sectionKeymaps.define('worktree', {
      RET: ({ row }) => {
        const w = row.value as { path?: string } | undefined;
        if (w?.path) void this.openForeignRepoStatus(this.absolutePath(w.path));
      },
    });
    // repository list bindings
    this.sectionKeymaps.define('reporef', {
      RET: ({ row }) => void this.repolistVisit(row),
      G: ({ row }) => void this.repolistVisit(row),
      m: ({ row }) => this.repolistMark(row, true),
      u: ({ row }) => this.repolistMark(row, false),
      f: () => void this.repolistFetch(),
      S: () => this.repolistCycleSort(),
    });
    // blame chunk: RET recursively visits REV:FILE
    this.sectionKeymaps.define('blame-chunk', {
      RET: ({ row }) => {
        const v = row.value as { hash?: string; file?: string; rev?: string } | undefined;
        if (v?.hash && v.file) {
          this.openBlob(v.hash, v.file);
          this.statusMessage = 'Visited blob at blame source';
          this.draw();
        }
      },
    });
    // reflog entries visit their revision
    this.sectionKeymaps.define('reflog-entry', {
      RET: ({ row }) => {
        const v = row.value as { hash?: string } | undefined;
        if (v?.hash) return this.showRevision(v.hash);
      },
    });
  }

  absolutePath(rel: string): string {
    if (rel.startsWith('/')) return rel;
    return require('path').join(this.buffer.repoRoot || this.repoRoot, rel);
  }

  private async visitSubmodule(modulePath: string): Promise<void> {
    const root = this.absolutePath(modulePath);
    const initialized = this.ctx.run(['-C', root, 'rev-parse', '--is-inside-work-tree']);
    if (initialized.code !== 0) {
      const ok = await this.confirm(`Initialize submodule ${modulePath}?`);
      if (!ok) return;
      const initializedNow = await this.run(
        () => this.ctx.runChecked(['submodule', 'update', '--init', '--', modulePath]),
        `Initialized ${modulePath}`,
      );
      if (!initializedNow) return;
    }
    await this.openForeignRepoStatus(root);
  }

  get buffer(): MagitBuffer { return this.views.current(); }

  private currentCommandRoot(): string {
    return this.buffer.repoRoot || this.repoRoot;
  }

  private commandRootForTransient(): string {
    return this.transient.active && this.transient.currentName === 'worktree'
      ? this.repoRoot : this.currentCommandRoot();
  }

  /** Run a command against the repository owning the current view. */
  private async withRepositoryContext<T>(root: string, fn: () => Promise<T>): Promise<T> {
    if (this.ctx.repoRoot === root) return fn();
    const previous = this.repositoryContextTail;
    let release!: () => void;
    this.repositoryContextTail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    const previousCtx = this.ctx;
    const previousRepo = this.repo;
    const nextCtx = new GitContext(root);
    nextCtx.executable = previousCtx.executable;
    nextCtx.invocationObserver = previousCtx.invocationObserver;
    this.ctx = nextCtx;
    try {
      this.repo = await internalMagitStatus(root, {
        untrackedFiles: this.statusOpts.untrackedFiles, executable: nextCtx.executable,
        observer: nextCtx.invocationObserver,
      });
      return await fn();
    } finally {
      this.ctx = previousCtx;
      this.repo = previousRepo;
      release();
    }
  }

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
    this.gitDebug = this.configFlag('tsmagit.git-debug');
    this.verboseRefresh = this.configFlag('tsmagit.verbose-refresh');
    const exe = this.ctx.config('tsmagit.git-executable');
    if (exe) this.ctx.executable = exe;
    const logMax = Number(this.ctx.config('tsmagit.process-log-max'));
    if (Number.isFinite(logMax) && logMax > 0) this.processLog.max = Math.floor(logMax);
    const childCounts = this.ctx.config('tsmagit.section-show-child-count');
    setShowChildCount(childCounts === 't' || childCounts === 'true' || childCounts === '1');
    // Status Options row knobs
    const ut = this.ctx.config('tsmagit.status-show-untracked-files');
    if (ut === 'no' || ut === 'normal' || ut === 'all') this.statusOpts.untrackedFiles = ut;
    const fl = Number(this.ctx.config('tsmagit.status-file-list-limit'));
    if (Number.isFinite(fl) && fl > 0) this.statusOpts.fileLimit = Math.floor(fl);
    const lc = Number(this.ctx.config('tsmagit.log-section-commit-count'));
    if (Number.isFinite(lc) && lc > 0) this.statusOpts.logSectionCount = Math.floor(lc);
    const mods = this.ctx.config('tsmagit.status-show-modules');
    this.statusOpts.showModules = mods !== 'nil' && mods !== 'false';
    // saved session-default refresh args (L w / D w write these)
    for (const kind of ['log', 'diff'] as const) {
      const saved = this.ctx.config(`tsmagit.default-${kind}-args`);
      if (saved) this.refreshDefaults[kind] = saved.split(/\s+/).filter(Boolean);
    }
  }

  private wireInvocationLogging(): void {
    const record = (invocation: {
      program: 'git' | 'shell'; args: string[]; code: number; stdout: string; stderr: string;
      repoRoot: string; cwd: string; signal?: string;
    }) => {
      const { program, args, code, stdout, stderr, repoRoot, cwd, signal } = invocation;
      const sideEffect = shouldLogInvocation(program, args);
      // magit-git-debug: failed value runs insert their stderr into the log
      if (!sideEffect && !(this.gitDebug && code !== 0)) return;
      if (!sideEffect && this.gitDebug && code !== 0) {
        const summary = scanErrorSummary(stderr.split('\n')) ?? stderr.trim().split('\n')[0] ?? `exit code ${code}`;
        this.statusMessage = `Git debug: ${summary}`;
      }
      const entry = this.processLog.begin(program, args, relativeCwd(repoRoot, cwd));
      entry.repoRoot = repoRoot;
      entry.signal = signal;
      entry.output = sideEffect
        ? [...stdout.split('\n'), ...stderr.split('\n')]
        : stderr ? stderr.split('\n') : [];
      if (!sideEffect) entry.stderrOnly = true;
      if (entry.output[entry.output.length - 1] === '') entry.output.pop();
      this.processLog.finish(entry, code, signal);
      if (this.buffer.mode.name === 'process') { this.rebuildView(this.buffer); this.drawCurrent(); }
    };
    this.ctx.invocationObserver = record;
  }

  transientEnv(): TransientEnv {
    return {
      currentBranch: this.repo?.HEAD?.name,
      currentRemote: this.repo ? remoteNet.getCurrentRemote(this.ctx) : undefined,
      mergeInProgress: !!this.repo?.mergeInProgress,
      rebaseInProgress: !!this.repo?.rebaseInProgress,
      sequencerInProgress: !!(this.repo?.cherryPickingState || this.repo?.revertingState),
      amInProgress: !!this.repo?.amState,
      bisectInProgress: !!this.repo?.bisectState,
      pullOrFetch: this.ctx.config('tsmagit.pull-or-fetch') === 't',
      notesMerging: notesMergingP(this.ctx),
      wipMode: wipOps.enabledP(this.ctx),
      sparseEnabled: sparseEnabledP(this.ctx),
    };
  }

  /** MiscUi seam for the M5 command flows (structurally satisfied here). */
  private misc(): misc.MiscUi {
    return {
      cus: () => this.lastCus,
      prompt: (t, d) => this.prompt(t, d),
      pickFrom: (items, p, o) => this.pickFrom(items, p, o),
      pickRef: (p, h) => this.pickRef(p, h),
      pickRemote: p => this.pickRemote(p),
      confirm: t => this.confirm(t),
      gatedConfirm: req => this.gatedConfirm(req),
      say: msg => { this.statusMessage = msg; this.draw(); },
      streaming: (args, cwd) => this.runStreaming('git', args, cwd),
      editor: args => this.suspendAndRun(() => this.runGitWithEditor(args)),
      openProcessView: () => this.openProcessView(),
      openForeignRepoStatus: root => this.openForeignRepoStatus(root),
      fileAtPoint: () => this.fileAtPoint(),
      showTextBuffer: (title, text) => this.showTextBuffer(title, text),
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
    if (this.transientCommandActive) this.transientCommandRefreshed = true;
    const started = Date.now();
    try {
      if (this.ctx.repoRoot !== this.repoRoot) {
        const repo = await internalMagitStatus(this.ctx.repoRoot, {
          untrackedFiles: this.statusOpts.untrackedFiles, executable: this.ctx.executable,
          observer: this.ctx.invocationObserver,
        });
        this.foreignRepoCache.set(this.ctx.repoRoot, repo);
        const b = this.views.all.find(view => view.mode.name === 'status' && view.repoRoot === this.ctx.repoRoot);
        if (b) await this.rebuildForeignStatus(b, repo);
        if (this.verboseRefresh) this.statusMessage = `Refreshed ${this.ctx.repoRoot} in ${Date.now() - started}ms`;
        return;
      }
      this.repo = await internalMagitStatus(this.repoRoot, {
        untrackedFiles: this.statusOpts.untrackedFiles, executable: this.ctx.executable,
        observer: this.ctx.invocationObserver,
      });
      this.rebuildStatusBuffer();
      if (this.verboseRefresh) this.statusMessage = `Refreshed ${this.repoRoot} in ${Date.now() - started}ms`;
    } catch (e) {
      const message = (e as Error).message;
      if (this.ctx.repoRoot === this.repoRoot && this.repo) {
        this.repo.statusError = message;
        this.rebuildStatusBuffer();
      } else {
        const b = this.views.all.find(view => view.mode.name === 'status' && view.repoRoot === this.ctx.repoRoot);
        const cached = this.foreignRepoCache.get(this.ctx.repoRoot);
        if (b && cached) {
          cached.statusError = message;
          b.setRoot(buildStatusSections(cached, this.statusViewOptions(b))[0]!);
        }
      }
      this.statusMessage = `refresh error: ${message}`;
    }
  }

  /** `g` refreshes the current buffer; the status hub always follows. */
  async refreshCurrentAndStatus(): Promise<void> {
    await this.refresh();
    if (this.buffer.mode.name !== 'status') await this.rebuildView(this.buffer);
  }

  /** `G` refresh-all: every open project view is rebuilt from git. */
  async refreshAll(): Promise<void> {
    if (this.ctx.repoRoot !== this.repoRoot) {
      await this.withRepositoryContext(this.repoRoot, () => this.refreshAll());
      return;
    }
    await this.refresh();
    for (const b of [...this.views.all]) await this.rebuildView(b);
  }

  private statusViewOptions(b = this.views.status): StatusViewOptions {
    const status = b;
    const filter = (status.meta.fileFilter as string[] | undefined) ?? [];
    const margin = status.meta.margin as StatusViewOptions['margin'];
    return {
      fileFilter: filter,
      fileLimit: this.statusOpts.fileLimit > 0 ? this.statusOpts.fileLimit : undefined,
      logSectionCount: this.statusOpts.logSectionCount,
      margin,
      hookNames: this.statusHookNames(),
      showRepository: this.configFlag('tsmagit.status-show-repository'),
      showRemote: this.configFlag('tsmagit.status-show-remote'),
      showUser: this.configFlag('tsmagit.status-show-user'),
    };
  }

  private configFlag(key: string): boolean {
    const value = this.ctx.config(key);
    return value === 't' || value === 'true' || value === '1';
  }

  private statusHookNames(): string[] | undefined {
    const configured = this.ctx.config('tsmagit.status-sections-hook');
    const names = configured?.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
    if (names) return this.statusOpts.showModules ? names : names.filter(n => n !== 'magit-insert-modules');
    if (!this.statusOpts.showModules) {
      return STATUS_SECTION_HOOKS.map(h => h.name).filter(n => n !== 'magit-insert-modules');
    }
    return undefined;
  }

  private refsHookNames(): string[] | undefined {
    const configured = this.ctx.config('tsmagit.refs-sections-hook');
    return configured?.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
  }

  private rebuildStatusBuffer(): void {
    // relation words for a running rebase (Information About In-Progress
    // Rebase row); computed fresh per refresh against the live git state
    const relations = this.repo.rebasingState
      ? computeRebaseRelations(this.ctx, { interactive: this.repo.rebasingState.interactive })
      : undefined;
    (this.repo as { rebaseRelations?: ReturnType<typeof computeRebaseRelations> }).rebaseRelations = relations ?? undefined;
    const built = buildStatusSections(this.repo, this.statusViewOptions())[0];
    const root = new Section('root');
    root.children.push(...(built?.children ?? []));
    const b = this.views.status;
    b.setRoot(root);
    if (b.cursor >= b.rows.length) b.cursor = Math.max(0, b.rows.length - 1);
  }

  /** Rebuild a non-hub status view (module / post-clone repositories). */
  private async rebuildForeignStatus(b: MagitBuffer, supplied?: MagitRepository): Promise<void> {
    let repo = supplied ?? this.foreignRepoCache.get(b.repoRoot);
    try {
      if (!repo) {
        repo = await internalMagitStatus(b.repoRoot, {
          untrackedFiles: this.statusOpts.untrackedFiles, executable: this.ctx.executable,
          observer: this.ctx.invocationObserver,
        });
        this.foreignRepoCache.set(b.repoRoot, repo);
      }
    } catch (e) {
      this.statusMessage = `refresh error: ${(e as Error).message}`;
      return;
    }
    const built = buildStatusSections(repo, this.statusViewOptions(b))[0];
    const root = new Section('root');
    root.children.push(...(built?.children ?? []));
    b.setRoot(root);
  }

  /** Rebuild a secondary view from its stored kind/args (G refresh semantics). */
  async rebuildView(b: MagitBuffer): Promise<void> {
    if (b.repoRoot && b.repoRoot !== this.ctx.repoRoot) {
      await this.withRepositoryContext(b.repoRoot, () => this.rebuildView(b));
      return;
    }
    switch (b.meta.kind) {
      case 'process':
        b.setRoot(buildProcessSections(this.processLog.entries, !this.isVisible(b)));
        return;
      case 'diff':
        this.rebuildDiffBuffer(b);
        return;
      case 'log':
      case 'log-select': {
        const revArgs = (b.meta.args as string[]) ?? [];
        const extra = (b.meta.extraArgs as string[]) ?? [];
        this.fillLogBuffer(b, revArgs, extra, Number(b.meta.limit ?? 256));
        return;
      }
      case 'reflog': {
        const ref = b.meta.value as string | undefined;
        const entries = fetchReflog(this.ctx, ref);
        b.setRoot(buildReflogSections(entries));
        return;
      }
      case 'cherry': {
        const upstream = (b.meta.upstream as string) ?? '@{upstream}';
        const headBranch = (b.meta.headBranch as string) ?? this.repo.HEAD?.name ?? 'HEAD';
        b.setRoot(buildCherrySections(upstream, headBranch, fetchCherries(this.ctx, upstream, headBranch)));
        return;
      }
      case 'refs': {
        this.fillRefsBuffer(b);
        return;
      }
      case 'revision': {
        const hash = (b.meta.args as string[])[0] ?? String(b.meta.value ?? 'HEAD');
        this.fillRevisionBuffer(b, hash);
        return;
      }
      case 'blob': {
        this.openBlobInto(b, String(b.meta.rev), String(b.meta.file));
        return;
      }
      case 'blame': {
        const { rev, file } = b.meta as { rev: string; file: string };
        const kind = (b.meta.blameKind as BlameKind | undefined) ?? 'addition';
        const r = this.ctx.run(this.blameGitArgs(
          rev, file, kind, (b.meta.blameArgs as string[] | undefined) ?? []));
        const style = (b.meta.blameStyle as BlameStyle | undefined) ?? this.blameStyle();
        b.setRoot(buildBlameSections(parseBlamePorcelain(r.stdout), file, rev, style));
        return;
      }
      case 'repolist': {
        const paths = discoverRepositories(this.ctx);
        const fresh = buildRepoListEntries(this.ctx, paths);
        // preserve marks across rebuilds (keyed by path)
        this.repoListEntries = fresh.map(e => ({
          ...e,
          marked: this.repoListEntries.find(old => old.path === e.path)?.marked,
        }));
        b.setRoot(buildRepoListSection(sortRepoEntries(this.repoListEntries, this.repoSortColumn, this.repoSortAscending)));
        return;
      }
      case 'status':
        if (b === this.views.status) this.rebuildStatusBuffer();
        else await this.rebuildForeignStatus(b);
        return;
      default:
        return; // static text views keep their content
    }
  }

  // ---------- log buffers ----------

  private fillLogBuffer(b: MagitBuffer, revArgs: string[], extraArgs: string[], limit: number): void {
    const wantGraph = extraArgs.includes('--graph');
    // --graph is display-only: the structured fetch must stay graph-free
    const fetchExtras = extraArgs.filter(a => a !== '-p' && !a.startsWith('-n') && a !== '--graph');
    const entries = fetchLogEntries(this.ctx, [...fetchExtras, '-n', String(limit), ...revArgs]);
    const graph = wantGraph ? fetchGraphPrefixes(this.ctx, revArgs, limit) : undefined;
    let patchesByHash: Map<string, string[]> | undefined;
    if (extraArgs.includes('-p')) {
      patchesByHash = this.fetchLogPatches(revArgs, limit);
    }
    const margin = (b.meta.margin as MarginOpts | undefined) ?? defaultMargin();
    b.meta.margin = margin;
    b.setRoot(buildLogSections(entries, { limit, margin, graph, patchesByHash }));
  }

  /** Per-commit patch bodies for log -p rendering (second pass). */
  private fetchLogPatches(revArgs: string[], limit: number): Map<string, string[]> {
    const map = new Map<string, string[]>();
    const SEP = '\x1e';
    const r = this.ctx.run(['log', '-p', '--no-color', `--format=%H${SEP}`, '-n', String(limit), ...revArgs]);
    if (r.code !== 0) return map;
    for (const chunk of r.stdout.split(SEP)) {
      const lines = chunk.replace(/^\n/, '').replace(/\n$/, '').split('\n');
      const hash = lines[0]?.trim();
      if (!hash || !/^[0-9a-f]{7,40}$/.test(hash)) continue;
      const body = lines.slice(1).filter(l => l.trim() !== '');
      if (body.length) map.set(hash, body);
    }
    return map;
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
  private queuedKeys: string[] = [];
  async handleKey(id: string): Promise<void> {
    const commandRoot = this.commandRootForTransient();
    if (this.ctx.repoRoot !== commandRoot) {
      await this.withRepositoryContext(commandRoot, () => this.handleKey(id));
      return;
    }
    if (this.pendingStatusCx) {
      this.pendingStatusCx = false;
      if (id === 'g') { await this.execCommand('status', []); return; }
      if (id === 'p') { await this.execCommand('status-parent', []); return; }
    }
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
    this.lastCus = cus;
    if (this.transient.active) {
      // Commands inside a transient may open a prompt overlay and await further keys;
      // the main loop must keep running to route them. Queue (don't drop) while busy.
      if (this.busy) { this.queuedKeys.push(id); return; }
      this.busy = true;
      void this.transient.handleKey(id)
        .catch(error => { this.statusMessage = `error: ${(error as Error).message}`; })
        .finally(() => {
          this.busy = false;
          this.drawCurrent();
          const q = this.queuedKeys.shift();
          if (q) void this.handleKey(q);
        });
      return;
    }

    const buf = this.buffer;
    // per-type section keymaps (magit-TYPE-section-map analog)
    const row = buf.currentRow();
    const typeHandler = row ? this.sectionKeymaps.lookup(row.section.type, id) : undefined;
    if (typeHandler) { await typeHandler({ section: row!.section, row: row! }); this.drawCurrent(); return; }

    // mode-local keymaps (magit-TYPE-mode-map analogs); synchronous so
    // plain buffer keys keep their old dispatch timing
    if (this.handlesModeKey(id)) {
      this.handleModeKey(id, cus);
      return;
    }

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
      // G keeps refresh-all (4.7.0 lisp binding); display-repository-buffer
      // lives on J exactly like magit-mode-map (issue 16 addendum #2).
      case 'G': await this.refreshAll(); this.statusMessage = 'Refreshed all buffers'; return;
      case 'J': return this.displayRepositoryBuffer();
      case '>': this.transient.open('sparse'); return;
      // copy family ([MAP:clipboard]); C-x C-w stays patch-save in diffs
      case 'C-w': await this.copySectionValue(cus); return;
      case 'M-w': this.copyBufferRevision(); return;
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
      case 'C-x': this.pendingStatusCx = true; return;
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
      case 'L':
        // log/status buffers consumed it in the mode layer; elsewhere lock
        this.toggleBufferLock(); return;
      case 'y':
        if (this.buffer.mode.name === 'refs' || cus > 0) { this.transient.open('show-refs'); return; }
        this.showRefsBuffer(); return;
      case 'Y': return this.showCherriesBuffer();
      case 'M-RET': return this.visitFileAtPoint(true);
      case 'e': {
        // ediff dwim ([MAP:ediff]): an unmerged file resolves in $EDITOR,
        // everything else opens the Ediffing popup
        const at = this.changeInfoAtPoint();
        if (at?.kind === 'unmerged') return this.editWorktreeFile(at.file);
        this.transient.open('ediff');
        return;
      }
      case 'E': this.transient.open('ediff'); return;
      // core dwim keys (same as dispatch)
      case 's': return this.stageAtPoint(false, cus > 0);
      case 'S': await this.execCommand('stage-all', []); return;
      case 'u': return this.stageAtPoint(true);
      case 'U': return this.execCommand('unstage-all', []);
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
      case 'x': return this.resetQuickly(cus > 0);
      case 't': this.transient.open('tag'); return;
      case 'M':
        // fresh scope per open; M C stores an override until next open
        this.remoteConfigureScope = undefined;
        this.transient.open('remote');
        return;
      case 'l': this.transient.open('log'); return;
      case 'd': this.transient.open('diff'); return;
      case 'i': this.transient.open('ignore'); return;
      case 'Z': this.transient.open('worktree'); return;
      case 'RET': return this.visitAtPoint();
      default:
        return;
    }
  }

  visibleRows(): number { return (process.stdout.rows ?? 24) - 3; }

  /**
   * Mode-local bindings (port of magit-TYPE-mode-map): log buffer keys,
   * diff context keys, refs transient duality, blob navigation.
   * Synchronous contract: async work is fired detached; always returns
   * after scheduling so callers redraw via the usual flow.
   */
  private handlesModeKey(id: string): boolean {
    const mode = this.buffer.mode.name;
    if (this.pendingCc) return true;
    if (id === 'C-c' && ['log', 'log-select', 'diff', 'revision', 'status'].includes(mode)) {
      // only claim C-c where a two-step binding can follow
      return true;
    }
    if ((mode === 'diff' || mode === 'revision') && (id === 'C-x' || this.pendingCx)) {
      // only claim C-x where C-x C-w (save as patch) can follow
      return true;
    }
    switch (mode) {
      case 'log':
      case 'log-select':
        return ['L', '=', '+', '-', 'j', ' ', 'DEL'].includes(id);
      case 'diff':
        return ['D', '-', '+', '0', 'j'].includes(id) || id === 'C-c';
      case 'revision':
        return id === 'D';
      case 'status':
        return id === 'L' || id === 'D';
      case 'refs':
        return id === 'y';
      case 'blob':
        return ['p', 'n', 'b'].includes(id);
      case 'blame':
        return ['n', 'N', 'p', 'P', 'b', 'r', 'f', 'B', 'c'].includes(id);
      case 'repolist':
        return id === '5';
      default:
        return false;
    }
  }

  private handleModeKey(id: string, cus: number): void {
    const buf = this.buffer;
    const mode = buf.mode.name;

    // two-step C-x C-w sequence: save diff as patch (magit-patch-save)
    if (this.pendingCx) {
      this.pendingCx = false;
      if (id === 'C-w' && (mode === 'diff' || mode === 'revision')) {
        void this.patchSaveFromDiffBuffer(true);
        return;
      }
      return; // consumed, unbound
    }
    if ((mode === 'diff' || mode === 'revision') && id === 'C-x') {
      this.pendingCx = true;
      this.draw();
      return;
    }

    // two-step C-c <key> sequences (buffer-level)
    if (this.pendingCc) {
      this.pendingCc = false;
      if (id === 'f' || id === 'M-g') {
        this.transient.open('file-dispatch');
        return;
      }
      if ((mode === 'log' || mode === 'log-select')) {
        if (id === 'C-b') { this.historyJump(buf, -1); this.draw(); return; }
        if (id === 'C-f') { this.historyJump(buf, +1); this.draw(); return; }
        if (id === 'C-n') { this.moveToParentCommit(buf); this.draw(); return; }
        if (id === 'C-c') {
          // selection-log pick fallback when not on a keymap row
          if (mode === 'log-select' && this.logSelect && this.commitAtPoint()) {
            const at = this.commitAtPoint()!;
            const hash = this.ctx.revParse(at) ?? at;
            const resolve = this.logSelect.resolve;
            this.logSelect = undefined;
            resolve(hash);
          }
          return;
        }
        if (id === 'C-k') { this.abortSelectLog(); return; }
      }
      if (id === 'TAB') {
        const r = buf.currentRow();
        if (r && !r.section.isRoot) { cycleSectionVisibility(r.section); buf.refreshRows(); }
        return;
      }
      return; // consumed, unbound
    }
    if (id === 'C-c') { this.pendingCc = true; return; }

    if (mode === 'log' || mode === 'log-select') {
      switch (id) {
        case 'L':
          this.transient.openSeeded('log-refresh', (buf.meta.extraArgs as string[]) ?? []);
          return;
        case '=':
          // toggle: limited -> unlimited, unlimited -> 256
          buf.meta.limit = buf.meta.limit ? undefined : 256;
          void (async () => {
            await this.rebuildView(buf);
            this.statusMessage = buf.meta.limit ? `Commit limit ${buf.meta.limit}` : 'Commit limit removed';
            this.draw();
          })();
          return;
        case '+': {
          buf.meta.limit = Math.min((Number(buf.meta.limit) || 256) * 2, 4096);
          void (async () => { await this.rebuildView(buf); this.statusMessage = `Commit limit ${buf.meta.limit}`; this.draw(); })();
          return;
        }
        case '-': {
          buf.meta.limit = Math.max(1, Math.floor((Number(buf.meta.limit) || 256) / 2));
          void (async () => { await this.rebuildView(buf); this.statusMessage = `Commit limit ${buf.meta.limit}`; this.draw(); })();
          return;
        }
        case 'j':
          void (async () => {
            const rev = await this.prompt('Jump to revision');
            if (!rev) return;
            this.recordHistory(buf);
            if (!this.jumpToRevision(buf, rev)) {
              this.statusMessage = `${rev} is not displayed in this log buffer`;
            }
            this.draw();
          })();
          return;
        case ' ':
        case 'DEL': {
          // [MAP:views] divergence: SPC/DEL open/update the revision view
          const c = this.commitAtPoint();
          if (c) this.showRevision(c);
          else this.statusMessage = 'No commit at point';
          this.draw();
          return;
        }
      }
    }

    if (mode === 'diff' && ['-', '+', '0'].includes(id)) {
      const cur = Number(buf.meta.context ?? 3);
      buf.meta.context = id === '0' ? 3 : Math.max(0, id === '-' ? cur - 1 : cur + 1);
      void (async () => { await this.rebuildView(buf); this.statusMessage = `Context ${buf.meta.context}`; this.draw(); })();
      return;
    }

    if (mode === 'diff' && id === 'j') {
      const stat = buf.rows.findIndex(r => r.section.type === 'diffstat');
      if (stat >= 0) buf.cursor = stat;
      else this.statusMessage = 'No diffstat in this buffer';
      this.draw();
      return;
    }

    if ((mode === 'diff' || mode === 'revision') && id === 'D') {
      this.transient.openSeeded('diff-refresh', [
        ...((buf.meta.extraArgs as string[]) ?? []),
        ...(buf.meta.context !== undefined && buf.meta.context !== 3 ? ['-U', String(buf.meta.context)] : []),
      ]);
      return;
    }

    if (mode === 'status' && buf === this.views.status && id === 'L') {
      this.transient.openSeeded('log-refresh', (buf.meta.logExtraArgs as string[]) ?? []);
      return;
    }

    if (mode === 'status' && buf === this.views.status && id === 'D') {
      this.transient.openSeeded('diff-refresh', (buf.meta.diffExtraArgs as string[]) ?? []);
      return;
    }

    if (mode === 'refs' && id === 'y') {
      this.transient.open('show-refs');
      return;
    }

    if (mode === 'blob') {
      switch (id) {
        case 'p': void this.blobNavigate(true).then(() => {}); return;
        case 'n': void this.blobNavigate(false).then(() => {}); return;
        case 'b': {
          const rev = String(buf.meta.rev ?? 'HEAD');
          const file = String(buf.meta.file ?? '');
          void this.openBlame(rev, file);
          return;
        }
      }
    }

    if (mode === 'blame') {
      switch (id) {
        case 'n': moveNextSibling(buf); this.draw(); return;
        case 'p': movePreviousSibling(buf); this.draw(); return;
        case 'N': return this.moveBlameChunkSameCommit(1);
        case 'P': return this.moveBlameChunkSameCommit(-1);
        case 'b': {
          // recursive blame: blame the parent of the chunk at point
          const row = buf.currentRow();
          const sec = row && enclosingSectionOfType(row, ['blame-chunk']);
          const v = sec?.value as { hash?: string; file?: string } | undefined;
          if (v?.hash && v.file) void this.openBlame(`${v.hash}^`, v.file);
          return;
        }
        case 'r': {
          const { rev, file } = buf.meta as { rev: string; file: string };
          void this.openBlame(rev, file, this.blameStyle(), 'removal');
          return;
        }
        case 'f': {
          const { rev, file } = buf.meta as { rev: string; file: string };
          void this.openBlame(rev, file, this.blameStyle(), 'reverse');
          return;
        }
        case 'B': this.transient.open('blame'); return;
        case 'c': {
          const styles: BlameStyle[] = ['headings', 'highlight', 'lines'];
          const current = (buf.meta.blameStyle as BlameStyle | undefined) ?? 'headings';
          const next = styles[(styles.indexOf(current) + 1) % styles.length]!;
          buf.meta.blameStyle = next;
          void this.rebuildView(buf).then(() => this.draw());
          return;
        }
      }
    }

    if (mode === 'repolist' && id === '5') {
      this.statusMessage = 'other-frame variant is n/a-terminal';
      this.draw();
      return;
    }

    void cus;
  }

  // ---------- log buffer helpers ----------

  /** Margin state for the current context (log buffers + status hub). */
  private currentMargin(): MarginOpts {
    const b = this.buffer;
    return (b.meta.margin as MarginOpts | undefined) ?? defaultMargin(this.ctx.config('tsmagit.log-margin') === 't');
  }

  private setCurrentMargin(m: MarginOpts): void {
    const b = this.buffer;
    if (b === this.views.status) this.views.status.meta.margin = m;
    else b.meta.margin = m;
  }

  private recordHistory(buf: MagitBuffer): void {
    const hist = (buf.meta.hist as { stack: number[]; ptr: number } | undefined) ?? { stack: [], ptr: -1 };
    hist.stack = hist.stack.slice(0, hist.ptr + 1);
    hist.stack.push(buf.cursor);
    hist.ptr = hist.stack.length - 1;
    buf.meta.hist = hist;
  }

  private historyJump(buf: MagitBuffer, dir: -1 | 1): boolean {
    const hist = buf.meta.hist as { stack: number[]; ptr: number } | undefined;
    if (!hist) { this.statusMessage = 'No buffer history'; return false; }
    const next = hist.ptr + dir;
    if (dir === -1 && hist.ptr === hist.stack.length - 1) {
      hist.stack.push(buf.cursor); // entering history records current position
    } else if (next < 0 || next >= hist.stack.length) {
      this.statusMessage = dir === -1 ? 'No earlier position' : 'No later position';
      return false;
    }
    hist.ptr = dir === -1 ? Math.min(next, hist.stack.length - 1) : next;
    const target = hist.stack[hist.ptr]!;
    buf.cursor = Math.min(target, buf.height - 1);
    this.statusMessage = dir === -1 ? 'Moved backward in history' : 'Moved forward in history';
    return true;
  }

  private jumpToRevision(buf: MagitBuffer, rev: string): boolean {
    const full = this.ctx.revParse(rev) ?? rev;
    const shortish = full.slice(0, 7);
    const idx = buf.rows.findIndex(r =>
      r.sectionStart && r.section.type === 'commit'
      && ((r.value as Partial<LogEntry>)?.hash === full
        || r.text.includes(shortish)
        || r.text.includes(rev)));
    if (idx < 0) return false;
    buf.cursor = idx;
    return true;
  }

  private moveToParentCommit(buf: MagitBuffer): boolean {
    const row = buf.currentRow();
    if (!row) return false;
    let commitVal: LogEntry | Commit | undefined;
    for (let i = row.path.length - 1; i >= 0; i--) {
      const v = row.path[i]!.value as Partial<LogEntry> | undefined;
      if (v?.hash) { commitVal = v as LogEntry; break; }
    }
    const parent = (commitVal as LogEntry | undefined)?.parents?.[0];
    void parent;
    // entries carry no parent list; resolve via git
    const hash = commitVal?.hash;
    if (!hash) return false;
    const r = this.ctx.run(['rev-parse', `${hash}^`]);
    if (r.code !== 0) { this.statusMessage = 'Commit has no parent'; return false; }
    const parentHash = r.stdout.trim();
    const idx = buf.rows.findIndex(rw => rw.sectionStart && rw.section.type === 'commit'
      && String((rw.value as Partial<LogEntry>)?.hash ?? '').startsWith(parentHash));
    if (idx < 0) { this.statusMessage = 'Parent not displayed'; return false; }
    this.recordHistory(buf);
    buf.cursor = idx;
    return true;
  }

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
    } else if (id === 'C-p' || id === 'M-p') {
      const history = ov.history ?? [];
      if (history.length > 0) {
        if (ov.historyIndex === undefined) ov.draft = ov.buffer;
        ov.historyIndex = Math.min((ov.historyIndex ?? -1) + 1, history.length - 1);
        ov.buffer = history[ov.historyIndex]!;
        ov.prefilled = false;
      }
    } else if (id === 'C-n' || id === 'M-n') {
      const history = ov.history ?? [];
      if (ov.historyIndex !== undefined) {
        ov.historyIndex -= 1;
        if (ov.historyIndex < 0) {
          ov.historyIndex = undefined;
          ov.buffer = ov.draft ?? '';
        } else ov.buffer = history[ov.historyIndex]!;
        ov.prefilled = false;
      }
    } else if (id === 'C-u') { ov.buffer = ''; ov.prefilled = false;
    } else if (id === 'DEL') { ov.buffer = (ov.buffer ?? '').slice(0, -1); ov.prefilled = false;
    } else if (id === 'ESC' || id === 'C-c') {
      this.overlay = undefined;
      this.pendingPromptResolve?.('');
    } else if (id.startsWith('M-')) { /* ignore alt combos */
    } else if (id.length === 1) {
      // replace-on-first-key: typing after a prefill REPLACES it instead of
      // appending ("1.2.3" + "4" ⇒ "4", not "1.2.34"); issue 16 addendum #7
      if (ov.prefilled) { ov.buffer = id; ov.prefilled = false; }
      else ov.buffer = (ov.buffer ?? '') + id;
    }
    this.draw();
  }

  private pendingPromptResolve?: (v: string) => void;

  prompt(text: string, defaultValue?: string, history?: string[]): Promise<string> {
    return new Promise(resolve => {
      this.pendingPromptResolve = v => resolve(v);
      this.overlay = {
        kind: 'prompt', prompt: text,
        buffer: defaultValue ?? '',
        prefilled: defaultValue !== undefined && defaultValue !== '',
        history: history?.filter(Boolean),
      };
    });
  }

  private transientConfigKey(menu: string, pool: string): string {
    const suffix = pool ? `${menu}-${pool}` : menu;
    return `tsmagit.transient-${suffix}-args`;
  }

  private transientHistoryKey(menu: string, pool: string, arg: string): string {
    const suffix = pool ? `${menu}-${pool}` : menu;
    return `tsmagit.transient-${suffix}-${arg.replace(/[^a-zA-Z0-9_.-]/g, '_')}-history`;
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

  /** magit-read-char-case analog: single-key lettered gate rendered in the
   * echo area; ESC aborts. Labels splice after the bracketed key so the
   * upstream "[o]urs/upper" shape survives verbatim. */
  async readCharCase(prompt: string, choices: Array<{ key: string; label: string }>): Promise<string | undefined> {
    this.statusMessage = `${prompt} ${choices.map(c => `[${c.key}]${c.label}`).join(' ')}`;
    this.draw();
    while (true) {
      const k = await this.takeKey();
      const hit = choices.find(c => c.key === k);
      if (hit) { this.statusMessage = ''; return hit.key; }
      if (k === 'ESC' || k === 'C-g') { this.statusMessage = 'Abort'; return undefined; }
      this.draw();
    }
  }

  /** Final stash-ladder rung ([lisp] s/r/c); the blocking files are listed
   * in the prompt body like upstream. */
  private stashAskChoice(conflicts: string[]): Promise<'s' | 'r' | 'c' | undefined> {
    const files = conflicts.length > 0 ? ` To do a three-way merge, these files have to be staged: ${conflicts.join(', ')}` : '';
    return this.readCharCase(`Could not apply stash because of unstaged changes.${files}`, [
      { key: 's', label: 'stage files and apply with "git apply --3way"' },
      { key: 'r', label: 'apply with "git apply --reject"' },
      { key: 'c', label: 'cancel' },
    ]) as Promise<'s' | 'r' | 'c' | undefined>;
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
  private async refreshAfterEffect(invoking: MagitBuffer): Promise<void> {
    await this.refresh();
    if (invoking !== this.views.status && invoking.mode.name !== 'status' && this.views.all.includes(invoking)) {
      await this.rebuildView(invoking);
    }
  }

  async run(fn: () => unknown, successMsg?: string): Promise<boolean> {
    const invoking = this.buffer;
    try {
      const result = await fn();
      const code = typeof result === 'number'
        ? result
        : result && typeof result === 'object' && 'code' in result
          ? Number((result as { code: unknown }).code)
          : 0;
      if (code !== 0) throw new Error(`operation failed (exit ${code})`);
      await this.refreshAfterEffect(invoking);
      if (successMsg) this.statusMessage = successMsg;
      this.draw();
      return true;
    } catch (e) {
      this.statusMessage = `error: ${(e as Error).message}`;
      this.draw();
      return false;
    }
  }

  /** Streaming side-effect run ([MAP:process]): output flows inline into the
   * log view; network operations do not block the UI contract. */
  async runStreaming(program: 'git' | 'shell', args: string[], cwd?: string): Promise<number> {
    const invoking = this.buffer;
    const sub = program === 'shell' ? args.join(' ').split(/\s+/)[0] ?? '' : (args.find(a => !a.startsWith('-')) ?? '');
    this.processIndicator = { text: ` ${program === 'shell' ? '' : 'git '}${sub}`.trimEnd(), failed: false };
    this.statusMessage = program === 'shell' ? 'Running shell command …' : 'Running git …';
    this.draw();
    const entry = await spawnLogged(this.ctx, this.processLog, program, args, {
      executable: this.ctx.executable,
      onSpawn: (e, child) => this.streamingChild.set(e.id, child),
      onAppend: () => {
        const cur = this.buffer;
        if (cur.meta.kind === 'process') { this.rebuildView(cur); }
        this.drawCurrent();
      },
    }, cwd);
    this.streamingChild.delete(entry.id);
    this.killedChildren.delete(entry.id);
    await this.refreshAfterEffect(invoking);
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
    return code;
  }

  openProcessView(): void {
    const root = this.ctx.repoRoot;
    const name = bufferName({ mode: 'process' }, root, new Set());
    const existing = this.views.all.find(b => b.meta.kind === 'process' && b.repoRoot === root);
    const b = existing ?? new MagitBuffer({ name: 'process', title: 'Git Processes' }, name);
    b.repoRoot = root;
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
    const commandRoot = cmd.startsWith('worktree-') ? this.repoRoot : this.currentCommandRoot();
    if (this.ctx.repoRoot !== commandRoot) {
      await this.withRepositoryContext(commandRoot, () => this.execCommand(cmd, args));
      return;
    }
    const ctx = this.ctx;
    const argStr = args.filter(a => a.startsWith('-') && !a.startsWith('--set-upstream='));
    switch (cmd) {
      // staging family
      case 'stage': return this.stageAtPoint(false, this.lastCus > 0);
      case 'unstage': return this.stageAtPoint(true);
      case 'stage-all': {
        // S = `git add -u`; C-u = --all [lisp magit-stage-modified].
        // stage-all-changes confirms only when something is already staged.
        if (this.repo.indexChanges.length > 0) {
          const ok = await this.gatedConfirm({ action: 'stage-all-changes' });
          if (!ok) return;
        }
        const ok = await this.run(() => ctx.runChecked(['add', this.lastCus > 0 ? '-A' : '-u', '.']),
          'Staged all');
        if (ok) this.wipTrigger('stage-all');
        return;
      }
      case 'unstage-all': {
        if (this.repo.workingTreeChanges.length > 0 || this.repo.untrackedFiles.length > 0) {
          const ok = await this.gatedConfirm({ action: 'unstage-all-changes' });
          if (!ok) return;
        }
        // [MAP:wip]: snapshot before the unstage-all family
        this.wipTrigger('unstage-all');
        await this.run(() => unstageAllOp(ctx), 'Unstaged all');
        return;
      }
      case 'discard': return this.discardAtPoint();
      case 'apply': return this.applyAtPoint(false);
      case 'reverse': return this.applyAtPoint(true);
      case 'refresh': await this.refreshCurrentAndStatus(); return;
      case 'refresh-all': await this.refreshAll(); return;
      case 'status':
        this.views.raise(this.views.status);
        await this.refresh();
        this.draw();
        return;
      case 'status-quick':
        const wasVisible = this.buffer === this.views.status;
        this.views.raise(this.views.status);
        if (wasVisible) await this.refresh();
        this.draw();
        return;
      case 'status-parent': {
        const superProject = ctx.run(['rev-parse', '--show-superproject-working-tree']).stdout.trim();
        const parent = superProject || findRepoRoot(require('path').dirname(ctx.repoRoot));
        if (!parent) { this.statusMessage = 'No parent repository'; this.draw(); return; }
        await this.openForeignRepoStatus(parent);
        return;
      }
      case 'quit': return void this.handleKey('q');

      // commit family — the message is composed in .git/COMMIT_EDITMSG in
      // an external editor ([MAP:editor]); git runs without -m
      case 'commit-create': {
        if (!(await this.commitAssert(argStr))) return;
        this.showStagedDiffBeforeEditor();
        await this.suspendAndRun(() => this.runGitWithEditor(['commit', ...argStr]));
        return;
      }
      case 'commit-amend': {
        // published-amend confirm [lisp]: singular lists the refs, plural
        // switches to "%d public branches"
        const publishers = this.publishingRefs();
        if (publishers.length > 0) {
          const ok = await this.gatedConfirm(publishers.length > 1
            ? {
                action: 'amend-published',
                pluralPrompt: 'This commit has already been published to %d public branches.\nDo you really want to modify it',
                items: publishers,
              }
            : {
                action: 'amend-published',
                prompt: `This commit has already been published to ${publishers.join(', ')}.\nDo you really want to modify it`,
              });
          if (!ok) return;
        }
        this.showStagedDiffBeforeEditor();
        const msg = args.includes('--no-edit');
        await this.suspendAndRun(() => this.runGitWithEditor(
          ['commit', '--amend', ...argStr], msg ? { GIT_EDITOR: 'true' } : {}));
        return;
      }
      case 'commit-extend': await this.run(() => extendCommit(ctx.repoRoot), 'Extended'); return;
      case 'commit-reword': {
        this.showStagedDiffBeforeEditor();
        await this.suspendAndRun(() => this.runGitWithEditor(['commit', '--amend', '--only']));
        return;
      }
      case 'commit-fixup': case 'commit-squash': case 'commit-instant-fixup': case 'commit-instant-squash': {
        const squashy = cmd.includes('squash');
        // target dwim: reachable commit at point, else selection log [lisp]
        let target = this.reachableCommitAtPoint();
        if (!target) target = await this.pickCommitViaLog(squashy ? 'Squash into commit' : 'Fixup into commit');
        if (!target) { this.statusMessage = 'Selection aborted'; this.draw(); return; }
        if (cmd.startsWith('commit-instant')) {
          await this.run(() => cmd.endsWith('fixup')
            ? instantFixup(ctx.repoRoot, target!)
            : instantSquash(ctx.repoRoot, target!), 'Instant applied');
          return;
        }
        // magit-commit-squash-confirm gate (default on)
        const ok = await this.gatedConfirm({
          action: undefined,
          prompt: `${squashy ? 'Squash into' : 'Fixup into'} ${target.slice(0, 7)}`,
        });
        if (!ok) return;
        await this.run(() => ctx.runChecked(['commit',
          ...(squashPickArgs(squashy ? 'squash' : 'fixup', target!)), '--no-edit']), 'Created');
        return;
      }
      case 'commit-alter': {
        const target = this.reachableCommitAtPoint() ?? await this.pickCommit('Alter commit');
        if (!target) return;
        this.showStagedDiffBeforeEditor();
        await this.suspendAndRun(() => this.runGitWithEditor(
          ['commit', ...squashPickArgs('alter', target)]));
        return;
      }
      case 'commit-augment': {
        const target = this.reachableCommitAtPoint() ?? await this.pickCommit('Augment');
        if (!target) return;
        this.showStagedDiffBeforeEditor();
        await this.suspendAndRun(() => this.runGitWithEditor(
          ['commit', ...squashPickArgs('augment', target)]));
        return;
      }
      case 'commit-revise': {
        const target = this.reachableCommitAtPoint() ?? await this.pickCommit('Revise commit');
        if (!target) return;
        this.showStagedDiffBeforeEditor();
        await this.suspendAndRun(() => this.runGitWithEditor(
          ['commit', ...squashPickArgs('revise', target)]));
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
      case 'branch-spinout': {
        const name = await this.prompt('Spin-out branch name');
        if (name) await this.run(() => branchCmds.spinout(ctx, name), `Spun out to ${name}`);
        return;
      }
      case 'branch-orphan': {
        const name = await this.prompt('Orphan branch name');
        const start = name ? await this.pickRef('With contents from', true) : '';
        if (name && start) await this.run(() => branchCmds.branchOrphan(ctx, name, start), `On orphan ${name}`);
        return;
      }
      case 'branch-or-checkout': {
        // hybrid dwim: resolvable input checks out; otherwise create
        const arg = await this.prompt('Checkout or create branch');
        if (!arg) return;
        await this.run(async () => {
          const cleaned = arg.replace(/^heads\//, '');
          if (ctx.revParse(cleaned)) { branchCmds.checkout(ctx, cleaned); return; }
          const start = await this.prompt(`Create and checkout ${cleaned} starting at`);
          const r = branchCmds.branchOrCheckout(ctx, arg, start || 'HEAD');
          if (r !== 0) throw new Error('checkout failed');
        }, `On ${arg}`);
        return;
      }
      case 'branch-checkout-remote': {
        const remote = await this.pickRemote('Checkout ref from remote');
        if (!remote) return;
        ctx.run(['fetch', remote]);
        const refs = ctx.run(['ls-remote', '--heads', remote]).stdout.split('\n').filter(Boolean)
          .map(l => l.split('\t')[1]!.replace('refs/heads/', ''));
        const ref = await this.pickFrom(refs.sort(alphabetical), 'Fetch and checkout ref');
        if (ref) await this.run(() => branchCmds.checkoutRemoteRef(ctx, remote, ref), `Checked out FETCH_HEAD (${remote}/${ref})`);
        return;
      }
      case 'branch-shelve': {
        const b = await this.pickBranch('Shelve branch');
        if (b) await this.run(() => branchCmds.branchShelve(ctx, b), `Shelved ${b}`);
        return;
      }
      case 'branch-unshelve': {
        const shelved = ctx.run(['for-each-ref', '--format=%(refname:short)', 'refs/shelved'])
          .stdout.split('\n').map(s => s.trim().replace(/^shelved\//, '')).filter(Boolean);
        const picked = await this.pickFrom(shelved.sort(alphabetical), 'Unshelve branch');
        if (picked) await this.run(() => branchCmds.branchUnshelve(ctx, picked), `Unshelved ${picked}`);
        return;
      }
      case 'branch-rename': {
        const oldN = await this.pickBranch('Rename branch');
        const newN = oldN ? await this.prompt(`New name for ${oldN}`) : '';
        if (oldN && newN) await this.run(() => branchCmds.branchRename(ctx, oldN, newN), `Renamed to ${newN}`);
        return;
      }
      case 'branch-delete': {
        // region over sibling branch sections offers batch delete [lisp]
        const buf = this.buffer;
        let branches: string[] | undefined;
        if (buf.hasRegion()) {
          const sel = buf.siblingSectionsInRegion();
          if ('sections' in sel && sel.sections.length > 1 && sel.sections.every(s => s.type === 'branch')) {
            branches = sel.sections.map(s => (s.value as { ref?: { name?: string } })?.ref?.name ?? '').filter(Boolean);
          }
        }
        if (!branches) {
          const b = await this.pickBranch('Delete branch');
          branches = b ? [b] : [];
        }
        if (branches.length === 0) return;
        if (branches.length > 1) {
          // selection-as-confirmation: item list + "Delete %d branches? "
          const ok = await this.gatedConfirm({
            action: undefined,
            pluralPrompt: 'Delete %d branches',
            items: branches,
          });
          if (!ok) return;
        }
        let failed: string[] = [];
        for (const b of branches) {
          let r = branchCmds.branchDelete(ctx, b);
          if (r !== 0) {
            const unmergedOk = await this.gatedConfirm({
              action: 'delete-unmerged-branch',
              prompt: `Delete unmerged branch ${b}`,
            });
            if (!unmergedOk) { failed.push(b); continue; }
            r = ctx.run(['branch', '-D', b]).code;
          }
          if (r !== 0) failed.push(b);
        }
        await this.refresh();
        this.statusMessage = failed.length === 0
          ? `Deleted ${branches.length} branch${branches.length === 1 ? '' : 'es'}`
          : `Failed to delete ${failed.join(', ')}`;
        this.draw();
        return;
      }
      case 'branch-reset': {
        const b = await this.pickBranch('Reset branch');
        const to = b ? await this.pickRef('Reset to', true) : '';
        if (!b || !to) return;
        // resetting the CURRENT branch with uncommitted changes discards
        // them (hard-reset semantics) -> raw hard-confirm, lisp verbatim
        const isCurrent = b === this.repo.HEAD?.name;
        if (isCurrent && (this.repo.workingTreeChanges.length > 0 || this.repo.indexChanges.length > 0)) {
          const ok = await this.confirm('Uncommitted changes will be lost.  Proceed? ');
          if (!ok) return;
        }
        await this.run(() => branchCmds.branchReset(ctx, b, to), `Reset ${b}`);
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
      case 'branch-set-pushdefault': {
        const r = await this.pickRemote('Set remote.pushDefault');
        if (r) { ctx.setConfig('remote.pushDefault', r); this.statusMessage = `remote.pushDefault = ${r}`; this.draw(); }
        return;
      }
      case 'branch-edit-description': {
        // git branch --edit-description composes in $EDITOR ([MAP:editor])
        const b = this.repo.HEAD?.name ?? await this.pickBranch('Describe branch');
        if (!b) return;
        await this.suspendAndRun(() => this.runGitWithEditor(['branch', '--edit-description', b]));
        return;
      }
      case 'branch-update-default': {
        // [lisp] magit-update-default-branch: compare the local default
        // branch with the freshly queried remote HEAD, then repoint.
        const local = remoteNet.getDefaultBranch(ctx);
        if (!local) { this.statusMessage = 'Cannot determine primary remote'; this.draw(); return; }
        const updated = remoteNet.getDefaultBranch(ctx, true);
        if (!updated) { this.statusMessage = 'Cannot determine new default branch'; this.draw(); return; }
        let oldname = local.branch;
        const newname = updated.branch!;
        if (oldname === newname) {
          const ans = await this.prompt(
            `Name of default branch is still \`${newname}', but the upstreams of some local branches might need updating.\nName of upstream branches to replace with \`${newname}': `);
          if (!ans) return;
          await this.run(() => remoteNet.setDefaultBranch(ctx, newname, ans!), 'Updated default branch');
          return;
        }
        if (!oldname) {
          oldname = await this.pickBranch(`Name of old default branch to be renamed to \`${newname}'`);
          if (!oldname) return;
        }
        const ok = await this.confirm(`Default branch changed from \`${oldname}' to \`${newname}' on ${updated.remote}.  Do the same locally?`);
        if (!ok) { this.statusMessage = 'Abort'; this.draw(); return; }
        await this.run(() => remoteNet.setDefaultBranch(ctx, newname, oldname!), 'Updated default branch');
        return;
      }

      // remote family
      case 'remote-add': {
        const name = await this.prompt('Remote name');
        if (!name) return;
        // [lisp] initial url derives from origin's url (org segment swap)
        const origin = ctx.config('remote.origin.url');
        let suggested: string | undefined;
        if (origin) {
          const i = origin.lastIndexOf('/');
          const h = i > 0 ? origin.lastIndexOf('/', i - 1) : -1;
          if (i > 0 && h >= 0) suggested = origin.slice(0, h + 1) + name + origin.slice(i);
        }
        const url = await this.prompt('Remote url', suggested);
        if (!url) return;
        await this.remoteAddWithPushDefault(name, url, argStr);
        return;
      }
      case 'remote-remove': {
        const r = await this.pickRemote('Delete remote');
        if (r) {
          await this.runStreaming('git', ['remote', 'remove', r]);
          remoteNet.cleanupPushVariables(ctx, r);
          await this.refresh();
        }
        return;
      }
      case 'remote-rename': {
        const r = await this.pickRemote('Rename remote');
        const n = r ? await this.prompt(`Rename ${r} to`) : '';
        if (r && n && r !== n) {
          await this.runStreaming('git', ['remote', 'rename', r, n]);
          remoteNet.cleanupPushVariables(ctx, r, n);
          await this.refresh();
        }
        return;
      }
      case 'remote-set-url': {
        const r = await this.pickRemote('Remote');
        const url = r ? await this.prompt('New URL') : '';
        if (r && url) await this.runStreaming('git', ['remote', 'set-url', r, url]);
        return;
      }
      case 'remote-prune': {
        const r = await this.pickRemote('Prune stale branches of remote');
        if (r) await this.runStreaming('git', ['remote', 'prune', r]);
        return;
      }
      case 'remote-prune-refspecs':
        await this.remotePruneRefspecs();
        return;
      case 'remote-unshallow':
        await this.remoteUnshallow(argStr);
        return;
      case 'remote-configure': {
        // C-u always prompts; otherwise reuse the current remote [lisp]
        let scope: string | undefined;
        if (!(this.lastCus > 0)) scope = remoteNet.getCurrentRemote(ctx);
        if (!scope) scope = await this.pickRemote('Configure remote');
        if (!scope) return;
        this.remoteConfigureScope = scope;
        this.transient.open('remote-config-vars');
        return;
      }
      // Remote Git Variables infixes ([lisp] magit-remote.<remote>.*)
      case 'remote-var': {
        const which = args[0] ?? '';
        const scope = await this.resolveRemoteVarScope(which);
        if (!scope) return;
        const variable = `remote.${scope}.${which}`;
        const isUrls = which === 'url' || which === 'pushurl';
        const prev = remoteNet.getConfigAll(ctx, variable);
        const input = await this.prompt(`Set ${variable} to`, prev.join(', '));
        if (input === '') {
          // emptied input unsets every value ([lisp] infix-set nil)
          if (isUrls) await this.applyRemoteUrlValues(scope, which === 'pushurl', prev, []);
          else remoteNet.setConfigAll(ctx, [], variable);
          this.statusMessage = `Unset ${variable}`;
          this.remoteConfigureScope = undefined;
          await this.refresh();
          this.draw();
          return;
        }
        if (isUrls) {
          await this.applyRemoteUrlValues(scope, which === 'pushurl', prev, input.split(/,\s*/).map(s => s.trim()).filter(Boolean));
        } else {
          const values = input.split(/,\s*/).map(s => s.trim()).filter(Boolean);
          remoteNet.setConfigAll(ctx, values, variable);
          this.statusMessage = values.length ? `${variable} = ${values.join(', ')}` : `Unset ${variable}`;
        }
        this.remoteConfigureScope = undefined;
        await this.refresh();
        this.draw();
        return;
      }
      case 'remote-var-tagopt': {
        const scope = await this.resolveRemoteVarScope('tagOpt');
        if (!scope) return;
        await this.cycleRemoteVarChoice(`remote.${scope}.tagOpt`, ['--no-tags', '--tags']);
        this.remoteConfigureScope = undefined;
        await this.refresh();
        this.draw();
        return;
      }
      case 'remote-var-head': {
        const scope = await this.resolveRemoteVarScope('followRemoteHEAD');
        if (!scope) return;
        await this.cycleRemoteVarChoice(`remote.${scope}.followRemoteHEAD`, ['create', 'always', 'warn']);
        this.remoteConfigureScope = undefined;
        await this.refresh();
        this.draw();
        return;
      }

      // fetch family ([MAP:process] streaming)
      case 'fetch-pushremote': {
        // C-u or unusable push-remote ⇒ configure first [lisp]
        let remote = remoteNet.getPushRemote(ctx, this.repo.HEAD?.name);
        if (!remote || !remoteNet.listRemotes(ctx).includes(remote) || this.lastCus > 0) {
          const varName = remoteNet.pushRemoteVariable(this.repo.HEAD?.name);
          remote = await this.pickRemote(`Set ${varName} and fetch from there`);
          if (!remote) return;
          ctx.setConfig(varName, remote);
        }
        await this.runStreaming('git', ['fetch', ...argStr, remote]);
        return;
      }
      case 'fetch-upstream': {
        // fallback chain via magit-get-current-remote t [lisp]; allowUnnamed
        // so a bare-url upstream can be fetched from directly
        const remote = remoteNet.getCurrentRemote(ctx, { allowUnnamed: true });
        if (!remote) {
          this.statusMessage = 'The "current" remote could not be determined';
          this.draw();
          return;
        }
        await this.runStreaming('git', ['fetch', ...argStr, remote]);
        return;
      }
      case 'fetch-other': {
        const r = await this.pickRemote('Fetch remote');
        if (r) await this.runStreaming('git', ['fetch', ...argStr, r]);
        return;
      }
      case 'fetch-all': await this.runStreaming('git', ['fetch', ...argStr, '--all']); return;
      case 'fetch-all-prune': await this.runStreaming('git', ['remote', 'update', '--prune']); return;
      case 'fetch-all-no-prune': await this.runStreaming('git', ['remote', 'update']); return;
      case 'fetch-branch': {
        const remote = await this.pickRemote('Fetch from remote or url');
        const br = remote ? await this.prompt('Fetch branch') : '';
        if (remote && br) await this.runStreaming('git', ['fetch', ...argStr, remote, br]);
        return;
      }
      case 'fetch-refspec': {
        const remote = await this.pickRemote('Fetch from remote or url');
        const spec = remote ? await this.prompt('Fetch using refspec') : '';
        if (remote && spec) await this.runStreaming('git', ['fetch', ...argStr, remote, spec]);
        return;
      }
      case 'fetch-modules': this.transient.open('fetch-modules'); return;
      case 'fetch-modules-run': {
        // git fetch --recurse-submodules (super-repo included); the
        // --verbose/--jobs defaults are seeded by the popup [lisp]
        await this.runStreaming('git', ['fetch', '--recurse-submodules', ...argStr]);
        // Tried anyway; a future Git release may fix this defect [lisp]
        if (remoteNet.listRemotes(ctx).length === 0) {
          this.statusMessage = 'Cannot fetch modules if super-repository has no remotes';
          this.draw();
        }
        return;
      }

      // pull family — git runs through the editor session ([MAP:editor])
      case 'pull-upstream': {
        const br = this.repo.HEAD?.name;
        if (!br) { this.statusMessage = 'No branch is checked out'; this.draw(); return; }
        let cfgRemote = ctx.config(`branch.${br}.remote`);
        let cfgMerge = ctx.config(`branch.${br}.merge`);
        const usable = remoteNet.getUpstreamBranch(ctx, br)
          || remoteNet.unnamedUpstreamP(cfgRemote, cfgMerge);
        if (this.lastCus > 0 || !usable) {
          // C-u or missing/invalid upstream ⇒ read + set, then pull there
          const up = await this.pickRef(`Set upstream of ${br} and pull from there`, false, false, true);
          if (!up) return;
          ctx.runChecked(['branch', '--set-upstream-to', up, br]);
          cfgRemote = ctx.config(`branch.${br}.remote`);
          cfgMerge = ctx.config(`branch.${br}.merge`);
        }
        if (!cfgRemote || !cfgMerge) { this.statusMessage = 'No upstream configured'; this.draw(); return; }
        await this.suspendAndRun(() => this.runGitWithEditor(['pull', ...argStr, cfgRemote!, cfgMerge!]));
        return;
      }
      case 'pull-pushremote': {
        const br = this.repo.HEAD?.name;
        if (!br) { this.statusMessage = 'No branch is checked out'; this.draw(); return; }
        let remote = remoteNet.getPushRemote(ctx, br);
        if (!remote || !remoteNet.listRemotes(ctx).includes(remote) || this.lastCus > 0) {
          const varName = remoteNet.pushRemoteVariable(br);
          remote = await this.pickRemote(`Set ${varName} and pull from there`);
          if (!remote) return;
          ctx.setConfig(varName, remote);
        }
        await this.suspendAndRun(() => this.runGitWithEditor(['pull', ...argStr, remote!, br]));
        return;
      }
      case 'pull-other': {
        const src = await this.pickRef('Pull', false, true);
        if (!src) return;
        // magit-get-tracked port: split REMOTE/BRANCH
        const i = src.indexOf('/');
        const remoteName = i > 0 ? src.slice(0, i) : '';
        const branchName = i > 0 ? src.slice(i + 1) : '';
        if (!remoteName || !remoteNet.listRemotes(ctx).includes(remoteName)) {
          this.statusMessage = `${src} is not a remote branch`;
          this.draw();
          return;
        }
        await this.suspendAndRun(() => this.runGitWithEditor(['pull', ...argStr, remoteName, branchName]));
        return;
      }

      // push family
      case 'push-upstream': {
        const br = this.repo.HEAD?.name;
        if (!br) { this.statusMessage = 'No branch is checked out'; this.draw(); return; }
        let cfgRemote = ctx.config(`branch.${br}.remote`);
        let cfgMerge = ctx.config(`branch.${br}.merge`);
        const usable = remoteNet.getUpstreamBranch(ctx, br)
          || remoteNet.unnamedUpstreamP(cfgRemote, cfgMerge)
          || remoteNet.validUpstreamP(ctx, cfgRemote, cfgMerge);
        const wargs = ['push', '-v', ...argStr];
        if (this.lastCus > 0 || !usable) {
          // candidates: REMOTE/B ∪ existing remote-tracking branches [lisp]
          const candidates = [
            ...remoteNet.listRemotes(ctx).map(r => `${r}/${br}`),
            ...ctx.run(['for-each-ref', '--format=%(refname:short)', 'refs/remotes']).stdout.split('\n').map(s => s.trim())
              .filter(Boolean).filter(s => !s.endsWith('/HEAD')),
          ];
          const upstream = await this.pickFrom([...new Set(candidates)], `Set upstream of ${br} and push there`) ?? undefined;
          if (!upstream) return;
          const si = upstream.indexOf('/');
          const head = si > 0 ? upstream.slice(0, si) : '';
          const tail = si > 0 ? upstream.slice(si + 1) : '';
          const remotes = remoteNet.listRemotes(ctx);
          if (head && remotes.includes(head)) {
            cfgRemote = head;
            // tracked branch keeps its raw ref; otherwise assume refs/heads/
            const full = ctx.run(['rev-parse', '--symbolic-full-name', `refs/remotes/${upstream}`]);
            cfgMerge = full.code === 0 && full.stdout.trim().startsWith('refs/')
              ? full.stdout.trim()
              : `refs/heads/${tail}`;
          } else {
            cfgRemote = remoteNet.getCurrentRemote(ctx) ?? 'origin';
            cfgMerge = upstream.startsWith('refs/') ? upstream : `refs/heads/${upstream}`;
          }
          ctx.setConfig(`branch.${br}.remote`, cfgRemote);
          ctx.setConfig(`branch.${br}.merge`, cfgMerge);
          const ok = await this.gatedConfirm({
            action: 'set-and-push',
            prompt: `Really use "${upstream}" as upstream and push "${br}" there`,
          });
          if (!ok) return;
          wargs.push('--set-upstream');
        }
        if (!cfgRemote || !cfgMerge) { this.statusMessage = 'No upstream configured'; this.draw(); return; }
        // raw B:MERGE refspec (works for unnamed/url upstreams too)
        wargs.push(cfgRemote, `${br}:${cfgMerge}`);
        await this.runStreaming('git', wargs);
        return;
      }
      case 'push-pushremote': {
        const br = this.repo.HEAD?.name;
        if (!br) { this.statusMessage = 'No branch is checked out'; this.draw(); return; }
        let remote = remoteNet.getPushRemote(ctx, br);
        if (!remote || !remoteNet.listRemotes(ctx).includes(remote) || this.lastCus > 0) {
          const varName = remoteNet.pushRemoteVariable(br);
          remote = (await this.pickRemote(`Set ${varName} and push there`)) ?? undefined;
          if (!remote) return;
          ctx.setConfig(varName, remote);
          const ok = await this.gatedConfirm({
            action: 'set-and-push',
            prompt: `Really use "${remote}" as push-remote and push "${br}" there`,
          });
          if (!ok) return;
        }
        // fully qualified on both sides ([lisp] #3847/#3872)
        await this.runStreaming('git', ['push', '-v', ...argStr, remote!, `refs/heads/${br}:refs/heads/${br}`]);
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
      case 'push-matching': {
        // single remote is used silently, else prompted [lisp]
        const target = await this.silentOrPickedRemote('Push matching branches to');
        if (target) await this.runStreaming('git', ['push', '-v', ...argStr, target, ':']);
        return;
      }
      case 'push-tags': {
        const target = await this.silentOrPickedRemote('Push tags to remote');
        if (target) await this.runStreaming('git', ['push', '-v', ...argStr, target, '--tags']);
        return;
      }
      case 'push-tag': {
        const tag = await this.pickTag('Push tag');
        if (!tag) return;
        const target = await this.silentOrPickedRemote(`Push ${tag} to remote`);
        if (target) await this.runStreaming('git', ['push', '-v', ...argStr, target, tag]);
        return;
      }

      // log family (sectioned buffers; refresh args seeded from defaults)
      case 'log-current': return this.showLog([this.repo.HEAD?.name ?? 'HEAD']);
      case 'log-head': return this.showLog(['HEAD']);
      case 'log-related': {
        const revs = new Set<string>(['HEAD']);
        const u = this.repo.HEAD?.upstream;
        if (u) revs.add(`${u.remote}/${u.name}`);
        const pr = this.pushRemoteName();
        if (pr && this.repo.HEAD?.name) revs.add(`${pr}/${this.repo.HEAD.name}`);
        return this.showLog([...revs]);
      }
      case 'log-branches': return this.showLog(['--branches']);
      case 'log-all-branches': return this.showLog(['--branches', '--remotes']);
      case 'log-all': return this.showLog(['--all']);
      case 'log-other': {
        const revs = await this.prompt('Log for revs (space separated)');
        if (!revs) return;
        return this.showLog(revs.split(/\s+/).filter(Boolean));
      }
      case 'log-matching-branches': {
        const pattern = await this.prompt('Log matching branches');
        if (pattern) this.showLog([`--branches=${pattern}`]);
        return;
      }
      case 'log-matching-tags': {
        const pattern = await this.prompt('Log matching tags');
        if (pattern) this.showLog([`--tags=${pattern}`]);
        return;
      }
      case 'log-merged': {
        await this.showMergedLog();
        return;
      }
      case 'log-index-wip':
        return this.showLog([wipOps.indexRef(ctx)]);
      case 'log-worktree-wip':
        return this.showLog([wipOps.wtreeRef(ctx)]);
      case 'wip-graph':
        return this.showLog([this.repo.HEAD?.name ?? 'HEAD', wipOps.indexRef(ctx), wipOps.wtreeRef(ctx)], ['--graph']);
      case 'reflog': return this.showReflogBuffer('Reflog');
      case 'reflog-head': return this.showReflogBuffer('Reflog HEAD', 'HEAD');
      case 'shortlog': {
        const out = ctx.run(['shortlog', '-sn', '--all']).stdout || ctx.run(['shortlog', '-sn']).stdout;
        return this.showTextBuffer('Shortlog', out);
      }
      // Refreshing Logs: L g/s/w/L/l/d
      case 'log-refresh-buffer': this.applyRefreshArgs(argStr); return;
      case 'log-set-default': this.refreshDefaults.log = [...argStr]; return this.applyRefreshArgs(argStr);
      case 'log-save-default':
        this.refreshDefaults.log = [...argStr];
        ctx.setConfig('tsmagit.default-log-args', argStr.join(' '));
        return this.applyRefreshArgs(argStr);
      case 'toggle-margin': {
        const m = this.currentMargin();
        m.shown = !m.shown;
        this.setCurrentMargin(m);
        await this.rebuildView(this.buffer);
        this.statusMessage = `Margin ${m.shown ? 'shown' : 'hidden'}`;
        this.draw();
        return;
      }
      case 'cycle-margin-style': {
        const m = this.currentMargin();
        m.style = m.style === 'age' ? 'age-abbreviated' : m.style === 'age-abbreviated' ? 'date' : 'age';
        this.setCurrentMargin(m);
        await this.rebuildView(this.buffer);
        this.statusMessage = `Margin style ${m.style}`;
        this.draw();
        return;
      }
      case 'toggle-margin-details': {
        const m = this.currentMargin();
        m.details = !m.details;
        this.setCurrentMargin(m);
        await this.rebuildView(this.buffer);
        this.statusMessage = `Margin details ${m.details ? 'shown' : 'hidden'}`;
        this.draw();
        return;
      }

      // diff family (persistent parsed buffers)
      case 'diff-dwim': return this.diffDwim();
      case 'diff-unstaged': return this.showDiff('unstaged', ['--no-color'], { title: 'Unstaged changes' });
      case 'diff-staged': return this.showDiff('staged', ['--cached'], { title: 'Staged changes' });
      case 'diff-worktree': return this.showDiff('worktree', ['HEAD'], { title: 'Working tree vs HEAD' });
      case 'diff-range': {
        const range = await this.prompt('Range (A..B)');
        if (range) return this.showDiff('range', [range], { range, title: `Diff range ${range}` });
        return;
      }
      case 'diff-paths': {
        const f = await this.pickFile('Diff paths');
        if (f) return this.showDiff('paths', ['--no-color', '--', f], { fileFilter: [f], title: f });
        return;
      }
      case 'show-commit': {
        const c = this.commitAtPoint() ?? await this.pickCommit('Show commit');
        if (c) return this.showRevision(c);
        return;
      }
      case 'stash-show-prompt': {
        const i = await this.pickStashIndex('Show stash');
        if (i !== undefined) return this.showStash(i);
        return;
      }
      // Refreshing Diffs: D g/s/w/t/T/r/f/F
      case 'diff-refresh-buffer': this.applyRefreshArgs(argStr); return;
      case 'diff-set-default': this.refreshDefaults.diff = [...argStr]; return this.applyRefreshArgs(argStr);
      case 'diff-save-default':
        this.refreshDefaults.diff = [...argStr];
        ctx.setConfig('tsmagit.default-diff-args', argStr.join(' '));
        return this.applyRefreshArgs(argStr);
      case 'toggle-refine-hunk': {
        const b = this.buffer;
        b.meta.refineHunk = !(b.meta.refineHunk === true);
        await this.rebuildView(b);
        this.statusMessage = `Hunk refinement ${b.meta.refineHunk ? 'on (word-diff)' : 'off'}`;
        this.draw();
        return;
      }
      case 'toggle-fontify-hunk':
        this.buffer.meta.fontifyHunk = this.buffer.meta.fontifyHunk !== true;
        await this.rebuildView(this.buffer);
        this.statusMessage = `Hunk fontification ${this.buffer.meta.fontifyHunk ? 'on' : 'off'}`;
        this.draw();
        return;
      case 'switch-range-type': {
        const range = this.buffer.meta.range as string | undefined;
        if (!range) { this.statusMessage = 'Not a range diff'; this.draw(); return; }
        const flipped = range.includes('...') ? range.replace('...', '..') : range.replace(/\.\.(?!\.)/, '...');
        this.buffer.meta.range = flipped;
        this.buffer.meta.args = [flipped];
        await this.rebuildView(this.buffer);
        this.statusMessage = `Range type ${flipped}`;
        this.draw();
        return;
      }
      case 'flip-revs': {
        const range = this.buffer.meta.range as string | undefined;
        if (!range) { this.statusMessage = 'Not a range diff'; this.draw(); return; }
        const sep = range.includes('...') ? '...' : '..';
        const parts = range.split(sep);
        if (parts.length !== 2) { this.statusMessage = 'Cannot flip range'; this.draw(); return; }
        const flipped = `${parts[1]}${sep}${parts[0]}`;
        this.buffer.meta.range = flipped;
        this.buffer.meta.args = [flipped];
        this.buffer.meta.revs = [parts[1], parts[0]];
        await this.rebuildView(this.buffer);
        this.statusMessage = `Flipped to ${flipped}`;
        this.draw();
        return;
      }
      case 'toggle-file-filter': {
        const b = this.buffer;
        // in the status buffer the filter restricts its file list sections
        if (b === this.views.status) {
          const cur = (b.meta.fileFilter as string[] | undefined) ?? [];
          if (cur.length === 0) {
            const files = new Set<string>();
            for (const c of [...this.repo.workingTreeChanges, ...this.repo.indexChanges, ...this.repo.untrackedFiles]) files.add(c.file);
            if (files.size === 0) { this.statusMessage = 'No file filter'; this.draw(); return; }
            b.meta.fileFilter = [...files].slice(0, 5);
          } else {
            b.meta.fileFilter = undefined;
          }
          await this.refreshCurrentAndStatus();
          const now = (b.meta.fileFilter as string[] | undefined);
          this.statusMessage = now ? `File filter: ${now.join(', ')}` : 'File filter removed';
          this.draw();
          return;
        }
        const cur = (b.meta.fileFilter as string[] | undefined) ?? [];
        if (cur.length === 0) {
          // derive filter from the files currently shown in the diff
          const files = new Set<string>();
          for (const r of b.rows) {
            const v = r.section.value as { change?: { file?: string } } | undefined;
            if (v?.change?.file) files.add(v.change.file);
          }
          if (files.size === 0) { this.statusMessage = 'No file filter'; this.draw(); return; }
          b.meta.fileFilter = [...files].slice(0, 5);
        } else {
          b.meta.fileFilter = undefined;
        }
        await this.rebuildView(b);
        const now = (b.meta.fileFilter as string[] | undefined);
        this.statusMessage = now ? `File filter: ${now.join(', ')}` : 'File filter removed';
        this.draw();
        return;
      }
      case 'refresh-buffer-args': this.applyRefreshArgs(argStr); return;

      // general-purpose visit commands ([MAP:visit])
      case 'find-file': {
        const rev = await this.pickRef('Find file in revision', true);
        if (!rev) return;
        const ls = ctx.run(['ls-tree', '-r', '--name-only', rev]);
        const files = ls.stdout.split('\n').filter(Boolean).sort(alphabetical);
        const file = await this.pickFrom(files, 'File');
        if (file) this.openBlob(rev, file);
        return;
      }
      case 'list-repositories': return this.showRepoList();

      // File-dispatch tree ([MAP:visit]): terminal equivalent of C-c f/M-g.
      case 'file-stage': {
        const file = await this.fileForDispatch();
        if (file) await this.run(() => stageFile(ctx, file), `Staged ${file}`);
        return;
      }
      case 'file-unstage': {
        const file = await this.fileForDispatch();
        if (file) await this.run(() => unstageFile(ctx, file), `Unstaged ${file}`);
        return;
      }
      case 'file-discard': {
        const file = await this.fileForDispatch();
        if (!file) return;
        const ok = await this.gatedConfirm({ action: 'discard', prompt: `Discard changes in "${file}"` });
        if (!ok) return;
        await this.run(() => this.ctx.runChecked(['checkout', '--', file]), `Discarded ${file}`);
        return;
      }
      case 'file-diff': {
        const file = await this.fileForDispatch();
        if (file) this.showDiff('paths', ['--no-color', '--', file], { fileFilter: [file], title: file });
        return;
      }
      case 'file-log': {
        const file = await this.fileForDispatch();
        if (file) this.showLog(['--', file]);
        return;
      }
      case 'file-blame': {
        const file = await this.fileForDispatch();
        if (file) await this.openBlame('HEAD', file);
        return;
      }
      case 'blame-addition': {
        const file = String(this.buffer.meta.file ?? '') || await this.fileForDispatch();
        if (!file) return;
        const rev = this.buffer.mode.name === 'blame' ? String(this.buffer.meta.rev ?? 'HEAD') : 'HEAD';
        await this.openBlame(rev, file, this.blameStyle(), 'addition', argStr);
        return;
      }
      case 'blame-removal': {
        if (this.buffer.mode.name !== 'blob' && this.buffer.mode.name !== 'blame') {
          this.statusMessage = 'Removal blame requires a blob or blame view';
          this.draw();
          return;
        }
        const file = String(this.buffer.meta.file ?? '');
        const rev = String(this.buffer.meta.rev ?? 'HEAD');
        if (file) await this.openBlame(rev, file, this.blameStyle(), 'removal', argStr);
        return;
      }
      case 'blame-reverse': {
        const file = String(this.buffer.meta.file ?? '') || await this.fileForDispatch();
        if (!file) return;
        const rev = this.buffer.mode.name === 'blame' || this.buffer.mode.name === 'blob'
          ? String(this.buffer.meta.rev ?? 'HEAD') : 'HEAD';
        await this.openBlame(rev, file, this.blameStyle(), 'reverse', argStr);
        return;
      }
      case 'blame-echo': {
        const file = String(this.buffer.meta.file ?? '') || await this.fileForDispatch();
        if (!file) return;
        const rev = this.buffer.mode.name === 'blame' || this.buffer.mode.name === 'blob'
          ? String(this.buffer.meta.rev ?? 'HEAD') : 'HEAD';
        await this.openBlame(rev, file, this.blameEchoStyle(), 'echo', argStr);
        return;
      }
      case 'blame-quit':
        if (this.buffer.mode.name === 'blame') await this.handleKey('q');
        return;
      case 'file-checkout': {
        const file = await this.fileForDispatch();
        const rev = file ? await this.pickRef('Checkout file from', true) : undefined;
        if (file && rev) await this.run(() => seqCmds.checkoutFile(ctx, file, rev), `Restored ${file}`);
        return;
      }

      // stash family ([lisp] magit-stash.el)
      case 'stash-both': {
        // merge-conflict guard, exact upstream wording
        if (stashMergeGuard(ctx)) {
          const ok = await this.confirm('Stashing and resetting during a merge conflict.  Applying the resulting stash won\'t restore the merge state.  Proceed anyway?');
          if (!ok) { this.statusMessage = 'Abort'; this.draw(); return; }
        }
        const msg = await this.prompt('Stash message (optional)');
        await this.runStreaming('git', ['stash', 'push', ...(msg ? ['-m', msg] : []), ...argStr.filter(a => a === '--include-untracked' || a === '--all'), '-u']);
        return;
      }
      case 'stash-index': {
        const msg = await this.prompt('Stash message (optional)');
        await this.run(() => stashIndexOnly(ctx, msg || undefined), 'Stashed index');
        return;
      }
      case 'stash-worktree': {
        const msg = await this.prompt('Stash message (optional)');
        const untracked = argStr.includes('--include-untracked') || argStr.includes('--all');
        await this.run(() => stashWorktreeOnly(ctx, msg || undefined, untracked), 'Stashed worktree');
        return;
      }
      case 'stash-keep-index': {
        const msg = await this.prompt('Stash message (optional)');
        await this.runStreaming('git', ['stash', 'push', '--keep-index', ...(msg ? ['-m', msg] : [])]);
        return;
      }
      case 'stash-push': {
        const paths = await this.pickFile('Stash path (empty=all)');
        await this.runStreaming('git', ['stash', 'push', ...(paths ? ['--', paths] : [])]);
        return;
      }
      // snapshot variants record state WITHOUT mutating worktree/index
      case 'snapshot-both': await this.run(() => snapshotStash(ctx, 'both'), 'Snapshot recorded'); return;
      case 'snapshot-index': await this.run(() => snapshotStash(ctx, 'index'), 'Snapshot recorded'); return;
      case 'snapshot-worktree': await this.run(() => snapshotStash(ctx, 'worktree'), 'Snapshot recorded'); return;
      case 'wip-commit':
        await this.run(() => wipOps.wipCommitExplicit(ctx), 'WIP snapshot recorded');
        return;
      case 'toggle-wip-mode': {
        const enabled = !wipOps.enabledP(ctx);
        await this.run(() => {
          wipOps.setEnabled(ctx, enabled);
          if (enabled) wipOps.wipCommit(ctx);
        }, enabled ? 'WIP mode enabled' : 'WIP mode disabled');
        return;
      }
      case 'stash-pop': {
        const i = await this.pickStashIndex('Pop stash');
        if (i === undefined) return;
        await this.run(async () => {
          const r = await applyStashLadder(ctx, i, (cs => this.stashAskChoice(cs)));
          if (r.code !== 0) throw new Error(`stash apply failed (${r.mode})`);
          // drop only on complete success: no conflicts left behind
          if (unmergedFiles(ctx).length > 0) return;
          branchCmds.stashDrop(ctx, i);
        }, 'Popped');
        return;
      }
      case 'stash-apply': {
        const i = await this.pickStashIndex('Apply stash');
        if (i === undefined) return;
        await this.run(async () => {
          const r = await applyStashLadder(ctx, i, (cs => this.stashAskChoice(cs)));
          if (r.code !== 0) throw new Error(`stash apply failed (${r.mode})`);
        }, 'Applied');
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
      case 'stash-branch-here': {
        // B here: create a branch at HEAD, apply the stash there, drop on
        // complete success ([lisp] magit-stash-branch-here)
        const name = await this.prompt('Branch here name');
        const i = name ? await this.pickStashIndex('Stash') : undefined;
        if (!name || i === undefined) return;
        await this.run(async () => {
          ctx.runChecked(['checkout', '-b', name]);
          const r = await applyStashLadder(ctx, i!, (cs => this.stashAskChoice(cs)));
          if (r.code !== 0) throw new Error(`stash apply failed (${r.mode})`);
          if (unmergedFiles(ctx).length > 0) return;
          branchCmds.stashDrop(ctx, i!);
        }, `On ${name}`);
        return;
      }
      case 'stash-format-patch': {
        const i = await this.pickStashIndex('Format patch');
        if (i === undefined) return;
        await this.run(() => {
          const r = ctx.runChecked(['format-patch', '--always', '-1', `stash@{${i}}`]);
          return r.stdout.trim();
        }, 'Patch written');
        return;
      }

      // merge family ([lisp] magit-merge.el)
      case 'merge-plain': case 'merge-editmsg': case 'merge-nocommit': {
        if (this.repo.mergeInProgress) { this.statusMessage = 'Merge already in progress'; return; }
        if (this.repo.workingTreeChanges.length > 0) {
          const ok = await this.confirm('Proceed with merge despite unstaged changes?');
          if (!ok) return;
        }
        const extra = [...argStr, ...args.filter(a => a === '--no-commit' || a === '--squash' || a === '--ff-only')];
        const ref = await this.pickRef('Merge from');
        if (!ref) return;
        if (cmd === 'merge-editmsg') {
          // under the editor handoff: pre-resolves the chain, pins
          // GIT_EDITOR, errors with the hint before git starts ([MAP:editor])
          await this.suspendAndRun(() => this.runGitWithEditor(['merge', '--no-ff', '--edit', ...extra, ref]));
        } else {
          await this.run(() => ctx.run(['merge', ...extra, ref]), `Merged ${ref}`);
        }
        return;
      }
      case 'merge-absorb': {
        // absorb: force-push the source branch to its push-remote first,
        // merge it locally, then delete it
        const src = await this.pickBranch('Absorb merged branch');
        if (!src) return;
        await this.run(async () => {
          const pushRemote = ctx.config(`branch.${src}.pushRemote`) ?? ctx.config('remote.pushDefault');
          if (pushRemote) ctx.runChecked(['push', '--force', pushRemote, src]);
          ctx.runChecked(['merge', ...argStr, src]);
          branchCmds.branchDelete(ctx, src);
        }, `Absorbed ${src}`);
        return;
      }
      case 'merge-dissolve': {
        // dissolve current INTO another local branch (that becomes current)
        const other = await this.pickBranch('Dissolve into branch');
        const current = this.repo.HEAD?.name;
        if (!other || !current) return;
        await this.run(async () => {
          ctx.runChecked(['checkout', other]);
          ctx.runChecked(['merge', '--ff-only', current]);
          branchCmds.branchDelete(ctx, current);
        }, `Dissolved ${current} into ${other}`);
        return;
      }
      case 'merge-squash': {
        const ref = await this.pickRef('Squash merge from');
        if (ref) await this.run(() => seqCmds.mergePlain(ctx, ref, ['--squash']), 'Squash merged (index only)');
        return;
      }
      case 'merge-preview': {
        const ref = await this.pickRef('Preview merge with');
        if (!ref) return;
        // preview is a parsed diff view; diff arguments are rejected there
        const mt = ctx.run(['merge-tree', '--write-tree', 'HEAD', ref]);
        if (mt.code !== 0 && !mt.stdout.trim()) {
          this.statusMessage = `merge-tree failed: ${mt.stderr.split('\n')[0]}`;
          this.draw();
          return;
        }
        const tree = mt.stdout.split('\n')[0]!.trim();
        this.showRawDiff(`Merge preview with ${ref}`, ['HEAD', tree]);
        return;
      }
      case 'merge-abort': {
        const ok = await this.gatedConfirm({ action: 'abort-merge' });
        if (!ok) return;
        await this.run(() => seqCmds.mergeAbort(ctx), 'Merge aborted');
        return;
      }

      // rebase family ([lisp] magit-rebase.el; default arg --autostash)
      case 'rebase-upstream': {
        const onto = await this.pickRef('Rebase onto', false, false, true);
        if (onto) await this.run(() => seqCmds.rebaseOnto(ctx, onto, argStr), 'Rebased');
        return;
      }
      case 'rebase-pushremote': {
        // configure-if-missing dwim (C-u forces the config prompt)
        let remote = this.pushRemoteName();
        if (!remote || this.lastCus > 0) {
          remote = await this.pickRemote(`pushRemote for ${this.repo.HEAD?.name ?? 'branch'}`);
          if (!remote) return;
          if (this.repo.HEAD?.name) ctx.setConfig(`branch.${this.repo.HEAD.name}.pushRemote`, remote);
        }
        const br = this.repo.HEAD?.name;
        if (!remote || !br) return;
        await this.suspendAndRun(() => ctx.interactive('git', ['rebase', ...argStr, `${remote}/${br}`]));
        return;
      }
      case 'rebase-other': {
        const onto = await this.pickRef('Rebase onto');
        if (onto) await this.suspendAndRun(() => ctx.interactive('git', ['rebase', ...argStr, onto]));
        return;
      }
      case 'rebase-autosquash': {
        const onto = await this.pickRef('Autosquash onto');
        if (onto) {
          await this.suspendAndRun(() => this.ctx.interactive('git', [
            '-c', 'sequence.editor=true', 'rebase', '-i', '--autosquash',
            ...argStr.filter(a => a !== '--autostash'), onto]));
        }
        return;
      }
      case 'rebase-subset': {
        const base = await this.pickRef('Base (commits after this)');
        const onto = base ? await this.pickRef('Onto') : '';
        if (base && onto) await this.suspendAndRun(() => ctx.interactive('git', ['rebase', ...argStr, '--onto', onto, base]));
        return;
      }
      case 'rebase-interactive': {
        // the beginning of a rebase is selected from a log (Select from Log)
        const onto = await this.pickCommitViaLog('Select beginning of rebase');
        if (onto) await this.suspendAndRun(() => ctx.interactive('git', ['rebase', ...argStr, '-i', `${onto}^`]));
        return;
      }
      case 'rebase-edit-commit': {
        const c = this.reachableCommitAtPoint() ?? await this.pickCommitViaLog('Edit commit');
        if (c) await this.suspendAndRun(() => seqCmds.rebaseEditSingle(ctx, c));
        return;
      }
      case 'rebase-continue':
        await this.suspendAndRun(() => seqCmds.rebaseContinue(ctx, this.lastCus > 0));
        return;
      case 'rebase-skip': await this.run(() => seqCmds.rebaseSkip(ctx), 'Skipped'); return;
      case 'rebase-abort': {
        const ok = await this.gatedConfirm({ action: 'abort-rebase', prompt: 'Abort this rebase' });
        if (!ok) return;
        await this.run(() => seqCmds.rebaseAbort(ctx), 'Rebase aborted');
        return;
      }
      case 'rebase-edit-todo': {
        // [MAP:editor]: edit .git/rebase-merge/git-rebase-todo directly
        const todo = gitMetadataPath(ctx, 'rebase-merge/git-rebase-todo');
        if (todo && require('fs').existsSync(todo)) {
          const ok = await this.editFileWithGit(todo);
          if (ok) await this.suspendAndRun(() => seqCmds.rebaseContinue(ctx));
          return;
        }
        await this.suspendAndRun(() => ctx.interactive('git', ['rebase', '-i', '--continue']));
        return;
      }
      case 'rebase-reword': {
        const c = await this.pickCommit('Reword commit');
        if (c) await this.suspendAndRun(() => seqCmds.rebaseRewordSingle(ctx, c));
        return;
      }
      case 'rebase-remove': {
        const c = await this.pickCommit('Drop commit');
        if (c) await this.suspendAndRun(() => seqCmds.rebaseRemoveSingle(ctx, c));
        return;
      }

      // revert/cherry family ([lisp] magit-sequence.el)
      case 'revert-commit': {
        // default --edit ([lisp]): the message is authored through an
        // editor session; git skips the editor without an explicit flag
        const commits = this.commitsInRegion() ?? [await this.pickCommit('Revert commit')];
        if (commits.filter(Boolean).length === 0) return;
        const flags = argStr.includes('--no-edit')
          ? argStr
          : [...new Set(['--edit', ...argStr])];
        await this.suspendAndRun(() => this.runGitWithEditor(
          ['revert', ...flags.filter(a => a !== '--no-commit'), ...commits.filter(Boolean) as string[]]));
        return;
      }
      case 'revert-nocommit': {
        const commits = this.commitsInRegion() ?? [await this.pickCommit('Revert (no commit)')];
        if (commits.filter(Boolean).length === 0) return;
        await this.run(() => seqCmds.revertCommits(ctx, commits.filter(Boolean) as string[], true), 'Reverted to index');
        return;
      }
      case 'cherry-copy': {
        const commits = this.commitsInRegion() ?? [await this.pickCommit('Pick commit')];
        if (commits.filter(Boolean).length === 0) return;
        await this.run(() => seqCmds.cherryPick(ctx, commits.filter(Boolean) as string[]), 'Cherry-picked');
        return;
      }
      case 'cherry-apply': {
        const commits = this.commitsInRegion() ?? [await this.pickCommit('Apply changes of commit')];
        if (commits.filter(Boolean).length === 0) return;
        const ok = await this.run(() => seqCmds.cherryApplyChanges(ctx, commits.filter(Boolean) as string[]), 'Applied to index');
        if (ok) this.wipTrigger('cherry-apply');
        return;
      }
      case 'cherry-harvest': {
        const other = await this.pickBranch('Harvest from branch');
        if (other) await this.run(() => seqCmds.cherryHarvest(ctx, other), `Harvested ${other}`);
        return;
      }
      case 'cherry-donate': {
        const other = await this.pickBranch('Donate commits to branch');
        if (other) await this.run(() => seqCmds.cherryDonate(ctx, other), `Donated to ${other}`);
        return;
      }
      case 'cherry-spinout': {
        const name = await this.prompt('Spinout branch name');
        if (name) await this.run(() => seqCmds.cherrySpinout(ctx, name), `Spun out to ${name}`);
        return;
      }
      case 'cherry-spinoff': {
        const name = await this.prompt('Spin-off branch name');
        if (name) await this.run(() => seqCmds.cherrySpinoff(ctx, name), `Spun off to ${name}`);
        return;
      }
      case 'sequencer-continue': await this.suspendAndRun(() => seqCmds.sequencerContinue(ctx)); return;
      case 'sequencer-skip': await this.run(() => seqCmds.sequencerSkip(ctx)); return;
      case 'sequencer-abort': {
        // route by the active sequencer; exact upstream wordings
        const kind = seqCmds.activeSequencer(ctx);
        const ok = kind === 'revert'
          ? await this.gatedConfirm({ action: 'abort-revert', prompt: 'Really abort revert' })
          : await this.gatedConfirm({ action: 'abort-cherry-pick', prompt: 'Really abort cherry-pick' });
        if (!ok) return;
        await this.run(() => seqCmds.sequencerAbort(ctx, kind), 'Sequence aborted');
        return;
      }

      // reset family ([lisp] magit-reset.el; all prompt for a commit,
      // defaulting to the one at point)
      case 'reset-mixed': case 'reset-soft': case 'reset-hard': case 'reset-keep': {
        const mode = cmd.split('-')[1] as 'mixed' | 'soft' | 'hard' | 'keep';
        const prompt = mode === 'hard' ? 'Hard reset current branch to' : `Reset (--${mode}) current branch to`;
        const to = await this.pickRef(prompt, true);
        if (to) {
          // [MAP:wip]: hard/keep reset the worktree ⇒ snapshot first
          if (mode === 'hard') this.wipTrigger('reset-hard');
          if (mode === 'keep') this.wipTrigger('reset-keep');
          await this.run(() => seqCmds.resetTo(ctx, to, mode), `Reset ${mode} to ${to}`);
        }
        return;
      }
      case 'reset-index-to': {
        const to = await this.pickRef('Reset index to', true);
        if (to) await this.run(() => seqCmds.resetIndex(ctx, to));
        return;
      }
      case 'reset-worktree': {
        // worktree only: checkout-index --force [lisp]
        const to = await this.pickRef('Reset worktree to', true);
        if (to) await this.run(() => seqCmds.resetWorktree(ctx, to), 'Worktree reset');
        return;
      }
      case 'checkout-file': {
        const f = await this.pickFile('Checkout file');
        const rev = f ? await this.pickRef('From revision', true) : '';
        if (f && rev) await this.run(() => seqCmds.checkoutFile(ctx, f, rev === 'HEAD' ? 'HEAD' : rev), `Restored ${f}`);
        return;
      }
      case 'reset-quickly': return this.resetQuickly(this.lastCus > 0);

      // tag family ([lisp] magit-tag.el; flows in commands/miscellaneous)
      case 'tag-create':
        await this.run(() => misc.tagCreate(ctx, this.misc(), argStr));
        return;
      case 'tag-release': {
        // C-u ⇒ annotated like t t [lisp]
        const wargs = this.lastCus > 0 && !argStr.includes('--annotate')
          ? [...argStr, '--annotate'] : argStr;
        // the flow suspends internally when it composes in $EDITOR
        await this.run(() => misc.tagRelease(ctx, this.misc(), wargs));
        return;
      }
      case 'tag-delete': {
        // region marking multiple tags deletes those [lisp]
        let tags: string[] | undefined;
        const buf = this.buffer;
        if (buf.hasRegion()) {
          const sel = buf.siblingSectionsInRegion();
          if ('sections' in sel && sel.sections.length > 1 && sel.sections.every(s => s.type === 'tag')) {
            tags = sel.sections.map(s => (s.value as { ref?: { name?: string } })?.ref?.name ?? '').filter(Boolean);
          }
        }
        if (!tags) {
          const def = this.tagAtPoint() ?? await this.pickTag('Delete tag');
          tags = def ? [def] : [];
        }
        await this.run(() => misc.tagDelete(ctx, this.misc(), tags), undefined);
        return;
      }
      case 'tag-prune': {
        await this.run(() => misc.tagPrune(ctx, this.misc()));
        return;
      }

      // notes family ([lisp] magit-notes.el; editor handoff per [MAP:editor])
      case 'notes-edit':
        await this.run(async () => {
          const obj = this.commitAtPoint() ?? 'HEAD';
          await misc.notesEdit(this.misc(), argStr, obj);
        });
        return;
      case 'notes-remove':
        await this.run(async () => {
          const obj = this.commitAtPoint() ?? 'HEAD';
          await misc.notesRemove(this.misc(), argStr, obj);
        });
        return;
      case 'notes-prune': return misc.notesPrune(ctx, this.misc(), argStr);
      case 'notes-merge': return misc.notesMerge(this.misc(), argStr);
      case 'notes-merge-commit': {
        const code = await misc.notesMergeCommit(this.misc());
        if (code !== 0) throw new Error(`Notes merge commit failed (exit ${code})`);
        return;
      }
      case 'notes-merge-abort': {
        const code = await misc.notesMergeAbort(this.misc());
        if (code !== 0) throw new Error(`Notes merge abort failed (exit ${code})`);
        return;
      }
      case 'notes-var-local-ref': return this.notesVar('core.notesRef', false);
      case 'notes-var-local-display': return this.notesVar('notes.displayRef', false);
      case 'notes-var-global-ref': return this.notesVar('core.notesRef', true);
      case 'notes-var-global-display': return this.notesVar('notes.displayRef', true);

      // ignore
      case 'gitignore-topdir': case 'gitignore-subdir': case 'gitignore-gitdir': case 'gitignore-system': {
        const pat = await this.prompt('Pattern to ignore');
        if (!pat) return;
        await this.run(() => {
          ctx.shell(`echo '${pat}' >> .gitignore`);
        }, `Ignored ${pat}`);
        return;
      }

      // worktree family ([lisp] magit-worktree.el)
      case 'worktree-checkout':
        await this.run(() => misc.worktreeCheckout(ctx, this.misc()));
        return;
      case 'worktree-branch':
        await this.run(() => misc.worktreeBranch(ctx, this.misc()));
        return;
      case 'worktree-move':
        await this.run(() => misc.worktreeMoveFlow(ctx, this.misc(), this.worktreeAtPoint(), this.startCwd));
        return;
      case 'worktree-delete':
        await this.run(() => misc.worktreeDelete(ctx, this.misc(), this.worktreeAtPoint(), this.startCwd));
        return;
      case 'worktree-status':
        await misc.worktreeStatus(ctx, this.misc(), this.worktreeAtPoint());
        return;

      // submodule family (flows in commands/miscellaneous)
      case 'submodule-add': return this.run(() => misc.submoduleAdd(ctx, this.misc(), argStr)).then(() => undefined);
      case 'submodule-register':
      case 'submodule-populate':
      case 'submodule-update':
      case 'submodule-sync':
      case 'submodule-depopulate': {
        const action = ({
          'submodule-register': 'register',
          'submodule-populate': 'populate',
          'submodule-update': 'update',
          'submodule-sync': 'synchronize',
          'submodule-depopulate': 'depopulate',
        } as const)[cmd];
        return this.run(() => misc.submoduleBulk(
          ctx, this.misc(), action!, this.selectedModules(), argStr)).then(() => undefined);
      }
      case 'submodule-remove':
        return this.run(() => misc.submoduleRemove(
          ctx, this.misc(), this.selectedModules(), argStr)).then(() => undefined);
      case 'list-submodules': return this.showSubmoduleList();

      // bisect
      case 'bisect-start': return this.execCommand('bisect-start-prompt', args);
      case 'bisect-mark': return this.execCommand('bisect-mark-prompt', args);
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

      // run (!): manual git/shell commands stream into the process log;
      // cwd variants run in the launch directory, not the topdir
      case 'git-command-topdir': case 'git-command-cwd': {
        const cmdline = await this.prompt(cmd === 'git-command-topdir' ? 'Git args (topdir)' : 'Git args (cwd)');
        if (cmdline) await this.runStreaming('git', cmdline.split(/\s+/).filter(Boolean),
          cmd === 'git-command-cwd' ? this.startCwd : undefined);
        return;
      }
      case 'shell-command-topdir': case 'shell-command-cwd': {
        const cmdline = await this.prompt(cmd === 'shell-command-topdir' ? 'Shell command (topdir)' : 'Shell command (cwd)');
        if (cmdline) await this.runStreaming('shell', [cmdline],
          cmd === 'shell-command-cwd' ? this.startCwd : undefined);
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
        ctx.setConfig('tsmagit.git-debug', this.gitDebug ? 't' : 'nil');
        this.statusMessage = `Git debug ${this.gitDebug ? 'enabled' : 'disabled'}`;
        this.draw();
        return;
      case 'toggle-verbose-refresh':
        this.verboseRefresh = !this.verboseRefresh;
        ctx.setConfig('tsmagit.verbose-refresh', this.verboseRefresh ? 't' : 'nil');
        this.statusMessage = `Verbose refresh ${this.verboseRefresh ? 'enabled' : 'disabled'}`;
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

      // clone & init & misc ([MAP] Cloning Repository row)
      case 'clone': this.transient.open('clone'); return;
      case 'clone-command': this.transient.open('clone'); return;
      case 'clone-regular': case 'clone-shallow': case 'clone-sparse':
      case 'clone-bare': case 'clone-mirror': case 'clone-shallow-since':
      case 'clone-shallow-exclude': {
        const url = await this.prompt('Clone URL');
        if (!url) return;
        const target = await this.prompt('Clone to directory', url.split('/').filter(Boolean).pop()?.replace(/\.git$/, '') ?? '');
        if (!target) return;
        const wargs = ['clone', ...argStr];
        if (cmd === 'clone-shallow') wargs.push('--depth', await this.prompt('Depth', '1'));
        if (cmd === 'clone-bare') wargs.push('--bare');
        if (cmd === 'clone-mirror') wargs.push('--mirror');
        if (cmd === 'clone-sparse') wargs.push('--no-checkout', '--filter=blob:none');
        if (cmd === 'clone-shallow-since') {
          const since = await this.prompt('Shallow since (date)');
          if (since) wargs.push(`--shallow-since=${since}`);
        }
        if (cmd === 'clone-shallow-exclude') {
          const excl = await this.prompt('Exclude remote branch');
          if (excl) wargs.push('--shallow-exclude=' + excl);
        }
        wargs.push(url, target);
        await this.runStreaming('git', wargs);
        // after clone: show the new repository's status
        const abs = require('path').isAbsolute(target) ? target : require('path').join(this.repoRoot, target);
        if (require('fs').existsSync(require('path').join(abs, '.git'))) {
          await this.openForeignRepoStatus(abs);
          this.statusMessage = `Cloned into ${target}`;
        }
        return;
      }
      case 'init': {
        const ok = await this.confirm(`git init in ${ctx.repoRoot}?`);
        if (ok) await this.run(() => ctx.run(['init']));
        return;
      }

      // ediff show variants collapse into the internal diff viewer ([MAP:ediff])
      case 'ediff-show-range': {
        const range = await this.prompt('Compare range (A..B)');
        if (range) return this.showDiff('range', [range], { range, title: `Diff range ${range}` });
        return;
      }
      case 'ediff-show-commit': {
        const c = this.commitAtPoint() ?? await this.pickCommit('Compare commit');
        if (c) return this.showDiff('commit', [`${c}^..${c}`], { revs: [`${c}^`, c], range: `${c}^..${c}`, title: `Diff ${c.slice(0, 7)}` });
        return;
      }
      case 'ediff-show-staged': return this.showDiff('staged', ['--cached'], { title: 'Staged changes' });
      case 'ediff-show-unstaged': return this.showDiff('unstaged', ['--no-color'], { title: 'Unstaged changes' });
      case 'ediff-show-worktree': return this.showDiff('worktree', ['HEAD'], { title: 'Working tree vs HEAD' });
      case 'ediff-resolve-file': {
        // resolve variant: unmerged file at point opens in $EDITOR
        const at = this.changeInfoAtPoint();
        if (!at || at.kind !== 'unmerged') { this.statusMessage = 'Not on an unmerged file'; this.draw(); return; }
        await this.editWorktreeFile(at.file);
        return;
      }
      case 'ediff-rebuild-file': {
        // E M: rebuild the conflicted file natively from sides+base,
        // keeping the .ORIG backup parity ([MAP:ediff])
        const at = this.changeInfoAtPoint();
        if (!at || at.kind !== 'unmerged') { this.statusMessage = 'Not on an unmerged file'; this.draw(); return; }
        await this.run(() => rebuildConflictFromStages(this.ctx, at.file),
          `Rebuilt ${at.file} (backup at ${at.file}.orig)`);
        return;
      }
      case 'ediff-stage-at-point': {
        // E s: plain stage/unstage drop-through
        const at = this.changeInfoAtPoint();
        if (!at) return;
        return this.stageAtPoint(at.kind === 'staged');
      }
      case 'ediff-mergetool':
        await this.suspendAndRun(() => ctx.interactive('git', ['mergetool']));
        return;

      // references buffer suffixes (tracer)
      case 'refs-head': return this.showRefsBuffer('HEAD');
      case 'refs-current': return this.showRefsBuffer(this.repo.HEAD?.name);
      case 'refs-other': {
        const other = await this.pickBranch('Compare with other branch');
        if (other) return this.showRefsBuffer(other);
        return;
      }
      case 'refs-count': {
        const b = this.views.all.find(x => x.meta.kind === 'refs');
        const cur = (b?.meta.showCommitCount as RefsOpts['showCommitCount']) ?? 'branch';
        const next: RefsOpts['showCommitCount'] = cur === 'branch' ? 'all' : cur === 'all' ? 'none' : 'branch';
        ctx.setConfig('tsmagit.refs-show-commit-count', next);
        if (b) { b.meta.showCommitCount = next; await this.rebuildView(b); }
        this.statusMessage = `Commit count: ${next}`;
        this.draw();
        return;
      }
      case 'cherries': return this.showCherriesBuffer();

      // bisect display + in-progress actions
      case 'bisect-start-prompt': {
        if (this.repo.workingTreeChanges.length > 0) {
          this.statusMessage = 'Bisecting requires a clean worktree';
          this.draw();
          return;
        }
        let bad: string | undefined, good: string | undefined;
        const buf = this.buffer;
        if (buf.hasRegion()) {
          const sel = buf.siblingSectionsInRegion();
          if ('sections' in sel && sel.sections.length >= 2 && sel.sections.every(s => s.type === 'commit')) {
            const revs = sel.sections.map(s => this.sectionRev(s)!).filter(Boolean);
            bad = revs[0]; good = revs[revs.length - 1]; // newest bad, oldest good
          }
        }
        if (!bad) bad = await this.prompt('Bad revision', 'HEAD') || undefined;
        if (!good) good = await this.prompt('Good revision') || undefined;
        if (!bad) { this.statusMessage = 'Aborted'; this.draw(); return; }
        if (good) {
          const anc = ctx.run(['merge-base', '--is-ancestor', good, bad]);
          if (anc.code !== 0) { this.statusMessage = `${good} is not an ancestor of ${bad}`; this.draw(); return; }
          await this.run(() => ctx.runChecked(['bisect', 'start', bad!, good!]), 'Bisect started');
        } else {
          await this.run(() => ctx.runChecked(['bisect', 'start', bad!]), 'Bisect started');
        }
        return;
      }
      case 'bisect-mark-prompt': {
        const term = await this.prompt('Mark as (bad/good/skip)', 'skip');
        if (!term) return;
        const rev = await this.prompt('Revision', 'HEAD');
        if (!rev) return;
        await this.run(() => seqCmds.bisectMark(ctx, term as 'bad' | 'good' | 'skip', rev), term);
        return;
      }
      case 'bisect-run': {
        const cmdline = await this.prompt('Bisect run command');
        if (cmdline) await this.suspendAndRun(() => ctx.interactive('git', ['bisect', 'run', 'sh', '-c', cmdline]));
        return;
      }
      case 'bisect-replay': {
        const file = await this.prompt('Replay log file');
        if (file) await this.run(() => ctx.runChecked(['bisect', 'replay', file]), 'Replayed');
        return;
      }
      // ---- Plain Patches (W) ----
      case 'patch-create':
        // dual-mode: first invoke opens the transient, c runs [lisp]
        this.transient.open('patch-create');
        return;
      case 'patch-create-run': {
        let range: string | undefined;
        const regionRevs = this.commitsInRegion();
        if (regionRevs?.length) {
          range = patchOps.patchRange(regionRevs);
        } else {
          const inp = await this.prompt('Create patches for range or commit');
          if (!inp) { this.transient.open('patch-create'); return; }
          range = patchOps.patchRange([inp]);
        }
        if (args.includes('--rfc') && args.some(a => a.startsWith('--subject-prefix='))) {
          this.statusMessage = '--subject-prefix and --rfc are incompatible';
          this.draw();
          return;
        }
        await this.run(() => ctx.runChecked(['format-patch', range!, ...args]), 'Created patches');
        const cover = patchOps.coverLetterPath(args, ctx.repoRoot);
        if (cover && require('fs').existsSync(cover)) {
          this.showTextBuffer(require('path').basename(cover), require('fs').readFileSync(cover, 'utf8'));
        }
        return;
      }
      case 'patch-apply':
        this.transient.open('patch-apply');
        return;
      case 'patch-apply-run': {
        const def = this.changeInfoAtPoint()?.file;
        let input = await this.prompt(def ? `Apply patch (${def})` : 'Apply patch');
        // [lisp] read-file-name: RET with empty input returns the default
        if (!input && def) input = def;
        if (!input) { this.transient.open('patch-apply'); return; }
        const file = require('path').isAbsolute(input) ? input : require('path').join(ctx.repoRoot, input);
        await this.run(() => ctx.runChecked(['apply', ...argStr, '--', file]), 'Applied patch');
        return;
      }
      case 'patch-save':
        await this.patchSaveFromDiffBuffer(false);
        return;
      case 'request-pull': {
        // email composition dropped per terminal-mappings.md point ruling:
        // capture `git request-pull` output into the viewer
        const remoteName = await this.pickRemote('Remote');
        const url = remoteName ? ctx.config(`remote.${remoteName}.url`) : undefined;
        if (!url) { this.statusMessage = remoteName ? `No url for ${remoteName}` : 'No remote'; this.draw(); return; }
        const start = await this.pickRef('Start', true, false, true);
        if (!start) return;
        const end = await this.pickRef('End', true) ?? 'HEAD';
        const r = ctx.run(['request-pull', start, url, end]);
        const body = r.stdout.trim() || r.stderr.trim() || '(no output)';
        this.showTextBuffer(`Request pull ${start}${end !== 'HEAD' ? `..${end}` : ''}`, body);
        if (r.code !== 0) this.statusMessage = `git request-pull failed (${r.code})`;
        this.draw();
        return;
      }

      // ---- Maildir Patches (w, git-am sequencer) ----
      case 'am-apply-patches': {
        // region-marked files are used as-is; else read one (file at point)
        let files: string[] | undefined;
        const buf = this.buffer;
        if (buf.hasRegion()) {
          const sel = buf.siblingSectionsInRegion();
          if ('sections' in sel && sel.sections.length > 0
            && sel.sections.every(s => ['file', 'untracked-file'].includes(s.type))) {
            files = sel.sections
              .map(s => (s.value as { change?: { file: string } })?.change?.file ?? '')
              .filter(Boolean);
          }
        }
        if (!files?.length) {
          const def = this.changeInfoAtPoint()?.file;
          let input = await this.prompt(def ? `Apply patch (${def})` : 'Apply patch');
          // [lisp] read-file-name: RET with empty input returns the default
          if (!input && def) input = def;
          if (!input) return;
          files = [input];
        }
        const abs = files.map(f => require('path').isAbsolute(f) ? f : require('path').join(ctx.repoRoot, f));
        await this.suspendAndRun(() => this.runGitWithEditor(['am', ...argStr, '--', ...abs]));
        return;
      }
      case 'am-apply-maildir': {
        const dir = await this.prompt('Apply mbox or Maildir');
        if (!dir) return;
        const abs = require('path').isAbsolute(dir) ? dir : require('path').join(ctx.repoRoot, dir);
        await this.suspendAndRun(() => this.runGitWithEditor(['am', ...argStr, abs]));
        return;
      }
      case 'am-continue': {
        if (!this.repo.amState) { this.statusMessage = 'Not applying any patches'; this.draw(); return; }
        if (this.repo.workingTreeChanges.length > 0) {
          this.statusMessage = 'Cannot continue due to unstaged changes';
          this.draw();
          return;
        }
        await this.suspendAndRun(() => this.runGitWithEditor(['am', '--continue']));
        return;
      }
      case 'am-skip': {
        if (!this.repo.amState) { this.statusMessage = 'Not applying any patches'; this.draw(); return; }
        await this.suspendAndRun(() => this.runGitWithEditor(['am', '--skip']));
        return;
      }
      case 'am-abort': {
        if (!this.repo.amState) { this.statusMessage = 'Not applying any patches'; this.draw(); return; }
        await this.run(() => ctx.runChecked(['am', '--abort']), 'Aborted am');
        return;
      }

      // ---- subtree family ([lisp] magit-subtree.el) ----
      case 'subtree-add': return this.run(() => misc.subtreeAdd(ctx, this.misc(), argStr)).then(() => undefined);
      case 'subtree-add-commit': return this.run(() => misc.subtreeAddCommit(ctx, this.misc(), argStr)).then(() => undefined);
      case 'subtree-merge': return this.run(() => misc.subtreeMerge(ctx, this.misc(), argStr)).then(() => undefined);
      case 'subtree-pull': return this.run(() => misc.subtreePull(ctx, this.misc(), argStr)).then(() => undefined);
      case 'subtree-push': return this.run(() => misc.subtreePush(ctx, this.misc(), argStr)).then(() => undefined);
      case 'subtree-split': return this.run(() => misc.subtreeSplit(ctx, this.misc(), argStr)).then(() => undefined);

      // ---- sparse checkout family (> prefix; cone mandatory [lisp]) ----
      case 'sparse-enable': {
        await this.run(() => misc.sparseEnable(ctx, this.misc(), argStr));
        return;
      }
      case 'sparse-set': return this.run(() => misc.sparseSet(ctx, this.misc())).then(() => undefined);
      case 'sparse-add': return this.run(() => misc.sparseAdd(ctx, this.misc())).then(() => undefined);
      case 'sparse-reapply': await this.runStreaming('git', ['sparse-checkout', 'reapply']); return;
      case 'sparse-disable': await this.runStreaming('git', ['sparse-checkout', 'disable']); return;

      // ---- bundle family (dispatch R; M-x-only upstream) ----
      case 'bundle-create-run': {
        await this.run(() => misc.bundleCreate(ctx, this.misc(), argStr));
        return;
      }
      case 'bundle-create-tracked':
        await this.run(() => misc.bundleCreateTracked(ctx, this.misc(), argStr));
        return;
      case 'bundle-update-tracked':
        await this.run(() => misc.bundleUpdateTracked(ctx, this.misc()));
        return;
      case 'bundle-verify': {
        await this.run(() => misc.bundleVerifyFlow(ctx, this.misc(), argStr));
        return;
      }
      case 'bundle-list-heads': {
        await this.run(() => misc.bundleListHeadsFlow(ctx, this.misc()));
        return;
      }

      // ---- Common Commands ----
      case 'display-repository-buffer': return this.displayRepositoryBuffer();

      default:
        this.statusMessage = `command not implemented yet: ${cmd}`;
        return;
    }
  }

  /** Refs (remote-tracking branches) containing HEAD = published places. */
  publishingRefs(): string[] {
    const r = this.ctx.run(['for-each-ref', '--contains', 'HEAD', '--format=%(refname:short)', 'refs/remotes']);
    return r.stdout.split('\n').map(s => s.trim()).filter(Boolean);
  }

  /** Commit at point when reachable from HEAD (fixup/squash target dwim). */
  reachableCommitAtPoint(): string | undefined {
    const c = this.commitAtPoint();
    if (!c) return undefined;
    const full = this.ctx.revParse(c);
    if (!full) return undefined;
    if (full === this.ctx.revParse('HEAD')) return full;
    return this.ctx.run(['merge-base', '--is-ancestor', full, 'HEAD']).code === 0 ? full : undefined;
  }

  /**
   * magit-commit-assert port [lisp]: gates plain create flows. Exact
   * upstream wordings kept verbatim (double spaces included).
   */
  private async commitAssert(args: string[]): Promise<boolean> {
    const staged = this.repo.indexChanges.length > 0
      || this.ctx.run(['diff', '--cached', '--quiet']).code !== 0;
    const unstaged = this.repo.workingTreeChanges.length > 0 || this.repo.untrackedFiles.length > 0;
    if (staged || (unstaged && args.includes('--all'))
      || args.some(a => ['--amend', '--allow-empty', '--reset-author', '-R'].includes(a))
      || args.some(a => a.startsWith('--author=') || a.startsWith('--date='))) {
      return true;
    }
    if (this.repo.rebaseInProgress && !unstaged) {
      const ok = await this.confirm('Nothing staged.  Continue in-progress rebase? ');
      if (!ok) return false;
      await this.suspendAndRun(() => seqCmds.rebaseContinue(this.ctx));
      return false;
    }
    const mergeMsg = metadataExists(this.ctx, 'MERGE_MSG');
    if (mergeMsg) {
      if (unmergedFiles(this.ctx).length > 0) {
        this.statusMessage = 'Unresolved conflicts';
        this.draw();
        return false;
      }
      if (this.repo.workingTreeChanges.length > 0
        && !(await this.confirm('Proceed with merge despite unstaged changes? '))) {
        this.statusMessage = 'Abort';
        this.draw();
        return false;
      }
      return true;
    }
    if (!unstaged) {
      this.statusMessage = 'Nothing staged (or unstaged)';
      this.draw();
      return false;
    }
    // magit-commit-ask-to-stage flow ('verbose' default: show the unstaged
    // diff before asking)
    this.showDiff('unstaged', ['--no-color'], { title: 'Unstaged changes' });
    const okAll = await this.confirm('Nothing staged.  Commit all uncommitted changes? ');
    if (!okAll) {
      this.statusMessage = 'Nothing staged';
      this.draw();
      return false;
    }
    if (stageAllOp(this.ctx) !== 0) {
      this.statusMessage = 'Could not stage all uncommitted changes';
      this.draw();
      return false;
    }
    await this.refresh();
    return true;
  }

  async suspendShell(cmdline: string): Promise<void> {
    await this.leaveScreen();
    const child = require('child_process');
    try { child.execSync(cmdline, { cwd: this.repoRoot, stdio: 'inherit' }); } catch { /* non-zero ok */ }
    await this.enterScreen();
    await this.refresh();
  }

  async suspendAndRun(fn: () => Promise<number>): Promise<number> {
    const invoking = this.buffer;
    let code = 127;
    await this.leaveScreen();
    try { code = await fn(); } finally { await this.enterScreen(); }
    await this.refreshAfterEffect(invoking);
    return code;
  }

  private leaveScreen(): void {
    process.stdout.write(NORMAL_SCREEN + SHOW_CURSOR);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  }
  private enterScreen(): void {
    process.stdout.write(ALT_SCREEN + HIDE_CURSOR);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
  }

  // ---------- transferring machinery ([MAP:process] / [MAP:confirm]) ----------

  /**
   * magit-remote-add port: add the remote, honoring
   * `tsmagit.remote-add-set-pushdefault` (mirror of
   * magit-remote-add-set-remote.pushDefault; default ask-if-unset).
   */
  private async remoteAddWithPushDefault(name: string, url: string, args: string[]): Promise<void> {
    const mode = this.ctx.config('tsmagit.remote-add-set-pushdefault') ?? 'ask-if-unset';
    const cur = this.ctx.config('remote.pushDefault');
    const asks = mode === 'ask' || (mode === 'ask-if-unset' && cur === undefined);
    if (asks) {
      const ok = await this.confirm(`Set \`remote.pushDefault' to "${name}"? `);
      if (ok) {
        await this.runStreaming('git', ['remote', 'add', ...args, name, url]);
        this.ctx.setConfig('remote.pushDefault', name);
        await this.refresh();
        this.statusMessage = `Added ${name} (pushDefault)`;
        this.draw();
        return;
      }
    }
    await this.runStreaming('git', ['remote', 'add', ...args, name, url]);
  }

  /** Scope for the remote-variable infixes: configure flow override,
   * else the current remote, else a prompted one [lisp]. */
  private async resolveRemoteVarScope(which: string): Promise<string | undefined> {
    const scope = this.remoteConfigureScope ?? remoteNet.getCurrentRemote(this.ctx)
      ?? await this.pickRemote('Configure remote');
    if (!scope) return undefined;
    void which;
    return scope;
  }

  /** magit--git-variable:urls save: set-url --add/--delete diffs. */
  private async applyRemoteUrlValues(remote: string, push: boolean, prev: string[], next: string[]): Promise<void> {
    const flag = push ? ['--push'] : [];
    const added = next.filter(x => !prev.includes(x));
    const removed = prev.filter(x => !next.includes(x));
    let first = prev.length === 0; // first value sets, later ones --add
    for (const v of added) {
      this.ctx.run(first
        ? ['remote', 'set-url', ...flag, remote, v]
        : ['remote', 'set-url', ...flag, '--add', remote, v]);
      first = false;
    }
    for (const v of removed) {
      this.ctx.run(['remote', 'set-url', ...flag, '--delete', remote, `^${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`]);
    }
    this.statusMessage = next.length ? `remote.${remote}.${push ? 'pushurl' : 'url'} = ${next.join(', ')}` : `Unset remote.${remote}.${push ? 'pushurl' : 'url'}`;
  }

  /**
   * magit--git-variable:choices port: the default read cycles through the
   * choice list and WRAPS last->first (magit-transient.el:95-115); unset is
   * only reachable via the C-u read, which prompts for an explicit choice
   * or an empty input meaning "(unset)".
   */
  private async cycleRemoteVarChoice(variable: string, choices: string[]): Promise<void> {
    const ctx = this.ctx;
    const cur = ctx.config(variable);
    if (this.lastCus > 0) {
      const v = (await this.prompt(`Set \`${variable}' to`, cur ?? '')).trim();
      if (v && !choices.includes(v)) { this.statusMessage = 'Abort'; this.draw(); return; }
      if (v) { ctx.setConfig(variable, v); this.statusMessage = `${variable} = ${v}`; }
      else { ctx.run(['config', '--unset', variable]); this.statusMessage = `Unset ${variable}`; }
      return;
    }
    const idx = cur ? choices.indexOf(cur) : -1;
    const next = choices[(idx + 1) % choices.length]!;
    ctx.setConfig(variable, next);
    this.statusMessage = `${variable} = ${next}`;
  }

  /** magit-remote-prune-refspecs port with verbatim prompt wordings. */
  private async remotePruneRefspecs(): Promise<void> {
    const ctx = this.ctx;
    const remote = await this.pickRemote('Prune refspecs of remote');
    if (!remote) return;
    const variable = `remote.${remote}.fetch`;
    const allSpecs = remoteNet.getConfigAll(ctx, variable);
    const stale = remoteNet.staleRefspecs(ctx, remote);
    if (stale.length === 0) {
      // [lisp] message uses %S: the remote name surfaces in sexp form
      this.statusMessage = `No stale refspecs for remote "${remote}"`;
      this.draw();
      return;
    }
    if (stale.length === allSpecs.length) {
      const choice = await this.readCharCase(`All of ${remote}'s refspecs are stale.  `, [
        { key: 's', label: 'replace with [d]efault refspec' },
        { key: 'r', label: '[r]emove remote' },
        { key: 'a', label: '[a]abort' },
      ]);
      if (choice === 's') {
        remoteNet.setConfigAll(ctx, [remoteNet.defaultRefspec(remote)], variable);
      } else if (choice === 'r') {
        await this.run(() => ctx.runChecked(['remote', 'rm', remote]), `Removed ${remote}`);
        return;
      } else {
        this.statusMessage = 'Abort';
        this.draw();
        return;
      }
      await this.refresh();
      this.draw();
      return;
    }
    // confirm per lisp shapes (magit-remote.el:206-215): empty items skip,
    // single refspec names itself, several refspecs take the item list
    let ok: boolean;
    if (stale.length === 1) {
      const s = stale[0]!;
      if (s.refs.length === 0) {
        ok = true; // magit-confirm with no items proceeds
      } else if (s.refs.length === 1) {
        ok = await this.gatedConfirm({
          action: 'prune-stale-refspecs',
          prompt: `Prune stale refspec ${s.refspec} and branch ${s.refs[0]}`,
        });
      } else {
        ok = await this.gatedConfirm({
          action: 'prune-stale-refspecs',
          pluralPrompt: `Prune stale refspec ${s.refspec} and ${s.refs.length} branches`,
          items: s.refs.map(r => `  ${r}`),
        });
      }
    } else {
      const items = stale.map(s => `${s.refspec}\n${s.refs.map(r => `  ${r}`).join('\n')}`);
      const total = stale.reduce((n, s) => n + s.refs.length, 0);
      ok = await this.gatedConfirm({
        action: 'prune-stale-refspecs',
        pluralPrompt: `Prune %d stale refspecs and ${total} branches`,
        items,
      });
    }
    if (!ok) return;
    const deleted: string[] = [];
    for (const s of stale) {
      ctx.run(['config', '--unset', variable, s.refspec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')]);
      for (const ref of s.refs) {
        const short = remoteNet.shortRevOf(ctx, ref);
        deleted.push(remoteNet.deleteBranchLogLine(ref, short));
        ctx.run(['update-ref', '-d', ref]);
      }
    }
    // magit--log-action wording surfaces in our echo-area analog
    await this.refresh();
    this.statusMessage = `Deleting ${deleted.length} branch${deleted.length === 1 ? '' : 'es'}\n${deleted.join('\n')}`;
    this.draw();
  }

  /** magit-remote-unshallow port (keeps the upstream reader quirk). */
  private async remoteUnshallow(args: string[]): Promise<void> {
    let remote = remoteNet.getCurrentRemote(this.ctx);
    if (!remote) remote = await this.pickRemote('Delete remote');
    if (!remote) return;
    const refspecs = remoteNet.getConfigAll(this.ctx, `remote.${remote}.fetch`);
    const standard = remoteNet.defaultRefspec(remote);
    if (refspecs.length === 1 && !refspecs[0]!.includes('*')) {
      const ok = await this.typedConfirm(`Also replace refspec ${refspecs[0]} with ${standard}? `);
      if (ok) this.ctx.setConfig(`remote.${remote}.fetch`, standard);
    }
    await this.runStreaming('git', ['fetch', ...args, '--unshallow', remote]);
  }

  /** Single-remote silent selection for tag/matching pushes [lisp]. */
  private async silentOrPickedRemote(prompt: string): Promise<string | undefined> {
    const remotes = remoteNet.listRemotes(this.ctx);
    if (remotes.length === 1) return remotes[0]!;
    return this.pickRemote(prompt);
  }

  /**
   * magit-patch-save port: write the current diff buffer to FILE using the
   * buffer arguments minus the excluded prefixes (default policy); C-u uses
   * every buffer argument.
   */
  private async patchSaveFromDiffBuffer(_viaKeybinding: boolean): Promise<void> {
    const b = this.buffer;
    const isDiffLike = b.meta.kind === 'diff' || b.mode.name === 'revision';
    if (!isDiffLike) { this.statusMessage = 'Only diff buffers can be saved as patches'; this.draw(); return; }
    const file = await this.prompt('Write patch file');
    if (!file) return;
    const bufArgs = ((b.meta.extraArgs as string[]) ?? []).slice();
    const usedArgs = patchOps.patchSaveArguments(bufArgs, patchOps.DEFAULT_PATCH_SAVE_POLICY, this.lastCus > 0);
    // arguments that reproduce the shown differences are always included
    const target = require('path').isAbsolute(file) ? file : require('path').join(this.ctx.repoRoot, file);
    const gitArgs = ['diff', '-p', ...usedArgs, ...(b.meta.args as string[]), '--no-color'];
    const filter = b.meta.fileFilter as string[] | undefined;
    if (filter?.length) gitArgs.push('--', ...filter);
    const r = this.ctx.run(gitArgs);
    require('fs').writeFileSync(target, r.stdout);
    await this.refresh();
    this.statusMessage = `Wrote ${target}`;
    this.draw();
  }

  // ---------- wip-mode snapshot triggers ([MAP:wip]) ----------
  /** Silent best-effort wip snapshot; only fires while the mode is on. */
  private wipTrigger(task: wipOps.WipTask): void {
    misc.wipSnapshot(this.ctx, task);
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
    // body rows of commit sections resolve to their owning section's value
    const sec = enclosingSectionOfType(row, ['commit']);
    if (sec) {
      const sv = sec.value as Partial<Commit> | undefined;
      if (sv?.hash) return sv.hash;
    }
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

  async stageAtPoint(unstage: boolean, intentToAdd = false): Promise<void> {
    // hunk-internal region first
    const linePatch = this.hunkRegionPatch();
    if (linePatch) {
      const flag = unstage ? '--reverse' : '--cached';
      const ok = await this.run(() => this.ctx.runChecked(['apply', '--whitespace=nowarn', '--recount', '--unidiff-zero', flag, '-'], linePatch.patch),
        unstage ? 'Unstaged lines' : 'Staged lines');
      if (!unstage && ok) this.wipTrigger('stage');
      return;
    }
    const targets = this.targetSections(['hunk', 'file']);
    if (targets.length > 1 || (targets.length === 1 && this.buffer.hasRegion())) {
      let n = 0;
      let failure: number | undefined;
      for (const t of targets) {
          if (t.type === 'hunk') {
          const v = t.value as { hunk?: { diff: string } };
          if (!v?.hunk) continue;
          const patch = patchForHunk(v.hunk as never);
          const code = unstage ? unstageHunk(this.ctx, patch) : stageHunk(this.ctx, patch);
          if (code !== 0) { failure = code; break; }
          n++;
        } else if (t.type === 'file') {
          const v = t.value as { change?: { file: string }; kind?: string };
          if (!v?.change) continue;
          if (unstage && v.kind !== 'staged') continue;
          if (!unstage && v.kind === 'staged') continue;
          const code = unstage ? unstageFile(this.ctx, v.change.file) : stageFile(this.ctx, v.change.file);
          if (code !== 0) { failure = code; break; }
          n++;
        }
      }
      if (failure !== undefined) {
        this.statusMessage = `error: ${unstage ? 'unstage' : 'stage'} failed (exit ${failure})`;
        this.draw();
        return;
      }
      if (n > 0) {
        await this.refreshCurrentAndStatus();
        if (!unstage) this.wipTrigger('stage');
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
          const st = await internalMagitStatus(this.repoRoot, { executable: this.ctx.executable });
          const ch = st.indexChanges.find(c => c.file === at.file)!;
          const hunk = ch.hunks?.find(h => h.diff.split('\n')[0] === at.hunkHeader);
          if (hunk) { await this.run(() => unstageHunk(this.ctx, patchForHunk(hunk))); return; }
        }
        await this.run(() => unstageFile(this.ctx, at.file), `Unstaged ${at.file}`);
        return;
      }
      // committed change: u reverses it in the index only
      // ([lisp] magit-unstage-committed dwim) on commit-diff surfaces
      const mode = this.buffer.mode.name;
      const diffType = this.buffer.meta.diffType as string | undefined;
      const isCommitSurface = this.buffer.meta.kind === 'revision' || diffType === 'commit';
      if ((mode === 'revision' || mode === 'diff') && isCommitSurface) {
        const revs = this.buffer.meta.revs as string[] | undefined;
        const range = this.buffer.meta.range as string | undefined;
        const revArgs = this.buffer.meta.args as string[] | undefined;
        const c = revs?.[1]
          ?? (range ? range.split(/\.\.\.?/)[1] : undefined)
          ?? (this.buffer.meta.kind === 'revision' ? revArgs?.[0] : undefined)
          ?? this.commitAtPoint();
        if (!c) { this.statusMessage = 'No commit at point'; return; }
        await this.run(() => {
          const patch = this.ctx.run(['diff', `${c}^`, c, '--no-color', '--', at.file]).stdout;
          this.ctx.runChecked(['apply', '--cached', '--reverse', '--whitespace=nowarn', '-'], patch);
        }, `Reversed ${at.file} in index`);
        return;
      }
      this.statusMessage = 'Not staged at point';
      return;
    }
    if (at.kind === 'staged') { this.statusMessage = 'Already staged'; return; }
    if (at.kind === 'untracked') {
      // C-u stages the path only, recording an intent-to-add entry
      const ok = intentToAdd
        ? await this.run(() => this.ctx.runChecked(['add', '--intent-to-add', '--', at.file]), `Staged ${at.file} (path only)`)
        : await this.run(() => stageFile(this.ctx, at.file), `Staged ${at.file}`);
      if (ok) this.wipTrigger('stage');
      return;
    }
    if (at.hunkValue && this.hunkAtPoint()) {
      const hunk = this.hunkAtPoint();
      const ok = await this.run(() => stageHunk(this.ctx, patchForHunk(hunk!)));
      if (ok) this.wipTrigger('stage');
      return;
    }
    const ok = await this.run(() => stageFile(this.ctx, at.file), `Staged ${at.file}`);
    if (ok) this.wipTrigger('stage');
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

  /** Combined-diff column at point ([lisp] smerge-match-conflict analog):
   * '+' in the first status column sits on ours, second column theirs. */
  private unmergedSideAtPoint(): 'o' | 't' | undefined {
    const row = this.buffer.currentRow();
    if (!row) return undefined;
    const t = row.text;
    if (t.length < 2) return undefined;
    const c0 = t[0]!, c1 = t[1]!;
    if (c0 === '+' && c1 !== '+' && c1 !== '-') return 'o';
    if (c1 === '+' && c0 !== '+' && c0 !== '-') return 't';
    return undefined;
  }

  /** Region over sibling commit sections -> their hashes (silent multi-select). */
  commitsInRegion(): string[] | undefined {
    const buf = this.buffer;
    if (!buf.hasRegion()) return undefined;
    const sel = buf.siblingSectionsInRegion();
    if ('sections' in sel && sel.sections.length > 0 && sel.sections.every(s => s.type === 'commit')) {
      const revs = sel.sections.map(s => this.sectionRev(s)!).filter(Boolean);
      return revs.length ? revs : undefined;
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

  /**
   * Apply/reverse class commands (`a` / `v`): apply the thing at point to
   * the worktree. C-u falls back to a 3-way merge ([lisp]); reversing
   * confirms ("Reverse region"/"Reverse hunk"/"Reverse %d hunks from %s").
   */
  async applyAtPoint(reverse: boolean): Promise<void> {
    const threeWay = this.lastCus > 0;
    const linePatch = this.hunkRegionPatch();
    if (linePatch) {
      if (reverse) {
        const ok = await this.gatedConfirm({ action: 'reverse', prompt: 'Reverse region' });
        if (!ok) return;
      }
      if (reverse) this.wipTrigger('discard-lines');
      const flags = ['--whitespace=nowarn', '--recount', '--unidiff-zero',
        ...(reverse ? ['--reverse'] : []), ...(threeWay ? ['--3way'] : [])];
      const ok = await this.run(() => this.ctx.runChecked(['apply', ...flags, '-'], linePatch.patch),
        reverse ? 'Reversed lines' : 'Applied lines');
      if (!reverse && ok) this.wipTrigger('apply');
      return;
    }
    const targets = this.targetSections(['hunk']);
    if (targets.length >= 1 && targets.every(t => t.type === 'hunk')) {
      if (reverse) {
        const file = this.changeInfoAtPoint()?.file ?? '';
        const ok = await this.gatedConfirm({
          action: 'reverse',
          prompt: targets.length > 1 ? undefined : 'Reverse hunk',
          pluralPrompt: targets.length > 1 ? `Reverse %d hunks from ${file}` : undefined,
          items: targets.map(() => ''),
        });
        if (!ok) return;
      }
      if (reverse) this.wipTrigger('discard-hunks');
      for (const t of targets) {
        const v = t.value as { hunk?: { diff: string } };
        if (!v?.hunk) continue;
        const flags = ['--whitespace=nowarn', ...(reverse ? ['--reverse'] : []),
          ...(threeWay ? ['--3way'] : [])];
        this.ctx.runChecked(['apply', ...flags, '-'], patchForHunk(v.hunk as never));
      }
      await this.refreshCurrentAndStatus();
      if (!reverse) this.wipTrigger('apply');
      this.statusMessage = reverse ? 'Reversed' : 'Applied';
      this.draw();
      return;
    }
    // whole-file variant: reverse a committed/staged change into the
    // worktree; plain apply of unstaged content is staging dwim
    const at = this.changeInfoAtPoint();
    if (!at) { this.statusMessage = 'Nothing to apply at point'; return; }
    if (!reverse) return this.stageAtPoint(false);
    const okFile = await this.gatedConfirm({
      action: 'reverse',
      prompt: `Reverse changes in "${at.file}"`,
    });
    if (!okFile) return;
    this.wipTrigger(reverse ? 'discard-file' : 'apply');
    await this.run(async () => {
      const diff = at.kind === 'staged'
        ? this.ctx.run(['diff', '--cached', '--no-color', '--', at.file]).stdout
        : this.ctx.run(['diff', `${this.commitAtPoint() ?? 'HEAD'}^`, this.commitAtPoint() ?? 'HEAD', '--no-color', '--', at.file]).stdout;
      this.ctx.runChecked(['apply', '--whitespace=nowarn', ...(threeWay ? ['--3way'] : []), '--reverse', '-'], diff);
    }, `Reversed ${at.file}`);
  }

  async discardAtPoint(): Promise<void> {
    // hunk-internal region first: marked lines are reverse-applied
    const linePatch = this.hunkRegionPatch();
    if (linePatch) {
      const ok = await this.gatedConfirm({ action: 'discard', prompt: 'Discard region' });
      if (!ok) return;
      this.wipTrigger('discard-lines');
      await this.run(() => this.ctx.runChecked(
        ['apply', '--whitespace=nowarn', '--recount', '--unidiff-zero', '--reverse', '-'], linePatch.patch),
        'Discarded lines');
      return;
    }
    // multi-section region discard with plural wording
    const buf = this.buffer;
    if (buf.hasRegion()) {
      const sel = buf.siblingSectionsInRegion();
      if ('sections' in sel && sel.sections.length > 1
        && sel.sections.every(s => s.type === 'file' || s.type === 'untracked-file')) {
        const files = sel.sections.map(s => (s.value as { change?: MagitChangeLike }).change?.file ?? '');
        const ok = await this.gatedConfirm({
          action: 'discard',
          prompt: `Discard changes in "${files[0]}"`,
          pluralPrompt: `Discard changes in ${files.length} files`,
          items: files.filter(Boolean),
        });
        if (!ok) return;
        this.wipTrigger('discard-file');
        for (const f of files) {
          const code = discardFile(this.ctx, f);
          if (code !== 0) {
            this.statusMessage = `error: discard ${f} failed (exit ${code})`;
            this.draw();
            return;
          }
        }
        await this.refreshCurrentAndStatus();
        this.draw();
        return;
      }
    }
    const at = this.changeInfoAtPoint();
    if (!at) { this.statusMessage = 'Nothing at point'; return; }
    // multi-hunk discard ([lisp] "Discard %d hunks from %s")
    const hunks = this.targetSections(['hunk']);
    if (at.kind !== 'untracked' && hunks.length > 1 && hunks.every(t => t.type === 'hunk')) {
      const ok = await this.gatedConfirm({
        action: 'discard',
        pluralPrompt: `Discard %d hunks from ${at.file}`,
        items: hunks.map(() => ''),
      });
      if (!ok) return;
      this.wipTrigger('discard-hunks');
      await this.run(async () => {
        for (const t of hunks) {
          const v = t.value as { hunk?: { diff: string } };
          if (!v?.hunk) continue;
          const code = discardHunk(this.ctx, patchForHunk(v.hunk as never));
          if (code !== 0) throw new Error(`discard hunk failed (exit ${code})`);
        }
      }, 'Discarded');
      return;
    }
    // unmerged file/hunk: keep-side gate ([lisp] "Keep side: [o]urs/upper
    // [b]ase [t]heirs/lower"); a point inside one side keeps it silently
    if (at.kind === 'unmerged') {
      const silent = this.unmergedSideAtPoint();
      const side = silent ?? await this.readCharCase('Keep side:', [
        { key: 'o', label: 'urs/upper' },
        { key: 'b', label: 'ase' },
        { key: 't', label: 'heirs/lower' },
      ]) as 'o' | 'b' | 't' | undefined;
      if (!side) return;
      this.wipTrigger('keep-unmerged-side');
      await this.run(() => keepUnmergedSide(this.ctx, at.file, side), `Kept ${side === 'o' ? 'ours' : side === 'b' ? 'base' : 'theirs'}`);
      return;
    }
    if (at.hunkValue && this.hunkAtPoint()) {
      const isUntracked = at.kind === 'untracked';
      const req: ConfirmRequest = isUntracked
        ? { action: 'delete', prompt: `Delete "${at.file}"` }
        : { action: 'discard', prompt: at.hunkValue ? 'Discard hunk' : `Discard unstaged changes in "${at.file}"` };
      const ok = await this.gatedConfirm(req);
      if (!ok) return;
      this.wipTrigger(isUntracked ? 'discard-file' : 'discard-hunks');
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
    this.wipTrigger('discard-file');
    if (at.kind === 'untracked') {
      await this.run(() => this.ctx.runChecked(['clean', '-f', '--', at.file]), `Deleted ${at.file}`);
      return;
    }
    await this.run(() => discardFile(this.ctx, at.file), `Discarded ${at.file}`);
  }

  /**
   * magit-reset-quickly port: reset HEAD+index to the prompted commit
   * (defaulting to the one at point); C-u makes it a hard reset.
   */
  async resetQuickly(hard = false): Promise<void> {
    const prompt = hard ? 'Hard reset current branch to' : 'Reset current branch to';
    const def = this.commitAtPoint() ?? this.repo.HEAD?.name;
    const items: string[] = [];
    if (def) items.push(def);
    const picked = await this.pickFrom(items, prompt, { fallbackDefault: items[0] });
    if (!picked) return;
    if (hard) this.wipTrigger('reset-hard');
    await this.run(() => seqCmds.resetTo(this.ctx, picked, hard ? 'hard' : 'mixed'),
      `${hard ? 'Hard reset' : 'Reset'} to ${picked}`);
  }

  async visitAtPoint(): Promise<void> {
    // dwim visit: stash -> stash show, ref/branch/tag -> revision, commit ->
    // revision, file/hunk -> side-aware blob/worktree visit ([MAP:visit])
    const row = this.buffer.currentRow();
    if (!row) return;
    const v = row.value as Record<string, unknown> | undefined;
    if (v && typeof v.index === 'number' && typeof (v as { message?: string }).message === 'string') {
      return this.showStash(v.index as number);
    }
    const refVal = v?.ref as { name?: string; commit?: string } | undefined;
    if (refVal?.commit || refVal?.name) {
      return this.showRevision(refVal.commit ?? refVal.name!);
    }
    const cherry = v as Partial<{ marker: string; hash: string }> | undefined;
    if (cherry?.hash && cherry.marker) return this.showRevision(cherry.hash);
    const hash = this.commitAtPoint();
    if (hash) return this.showRevision(hash);
    const at = this.changeInfoAtPoint();
    if (at) return this.visitFileAtPoint(false);
    this.statusMessage = 'Nothing to visit at point';
  }

  /**
   * Side-aware file/blob visit ([MAP:visit], Visiting-from-a-Diff row):
   * added/context lines go to the new/right side, removed lines to the
   * old/left side. Worktree variant always edits the real file (M-RET).
   */
  async visitFileAtPoint(worktreeVariant: boolean): Promise<void> {
    const buf = this.buffer;
    const row = buf.currentRow();
    if (!row) return;
    let file: string | undefined;
    let kind: string | undefined;
    let hunkSection: Section | undefined;
    let changeKind: string | undefined;
    for (let i = row.path.length - 1; i >= 0; i--) {
      const sec = row.path[i]!;
      if (sec.type === 'hunk') hunkSection = sec;
      if (sec.type === 'file') {
        const fv = sec.value as { change?: { file: string }; kind?: string } | undefined;
        if (fv?.change) { file = fv.change.file; changeKind = fv.kind; }
      }
    }
    if (!file) {
      const at = this.changeInfoAtPoint();
      if (at) { file = at.file; kind = at.kind; }
    }
    kind = changeKind ?? kind;
    if (!file) { this.statusMessage = 'No file at point'; return; }

    const mode = buf.mode.name;
    const diffType = buf.meta.diffType as DiffType | undefined;
    const offset = hunkSection ? this.hunkBodyOffset(buf, hunkSection) : 0;

    // status buffer semantics: unstaged/untracked files are real files,
    // staged rows visit the index blob
    if (mode === 'status' || !diffType) {
      if (worktreeVariant || kind === 'untracked' || kind === 'unstaged') {
        return this.editWorktreeFile(file, offset);
      }
      return this.openBlob(`:${file}`, file);
    }

    const [leftRev0, rightRev0] = this.diffSideRevs(buf);
    const side = worktreeVariant ? 'right' : this.pointOnRemovedLine(buf) ? 'left' : 'right';
    const mappedLine = hunkSection ? this.mapDiffLine(buf, hunkSection, side) : undefined;
    if (worktreeVariant) return this.editWorktreeFile(file, mappedLine ?? offset);
    if (side === 'left') {
      // old/left side: index blob for staged/unstaged diffs, else rev:file
      const rev = diffType === 'unstaged' || diffType === 'staged'
        ? this.indexBlobOrHead(file)
        : leftRev0 ? `${leftRev0}:${file}` : `HEAD:${file}`;
      return this.openBlob(rev, file, mappedLine);
    }
    if (diffType === 'unstaged') return this.editWorktreeFile(file, mappedLine);
    const rev = diffType === 'staged'
      ? this.indexBlobOrHead(file)
      : rightRev0 ? `${rightRev0}:${file}` : 'HEAD';
    return this.openBlob(rev, file, mappedLine);
  }

  /** Index stage-0 blob when present, else the HEAD blob (visit fallback). */
  private indexBlobOrHead(file: string): string {
    const e = this.ctx.run(['cat-file', '-e', `:${file}`]);
    return e.code === 0 ? `:${file}` : `HEAD:${file}`;
  }

  /** Rows from the hunk header to point that belong to the hunk body. */
  private hunkBodyOffset(buf: MagitBuffer, hunkSec: Section): number {
    let count = 0;
    let inside = false;
    for (const r of buf.rows) {
      if (r.section === hunkSec && r.text.startsWith('@@')) { inside = true; continue; }
      if (inside) {
        if (r.section !== hunkSec) break;
        if (buf.cursor === buf.rows.indexOf(r)) break;
        count++;
      }
    }
    return Math.max(0, count);
  }

  /** True when the row at point is a `-` line inside a hunk. */
  private pointOnRemovedLine(buf: MagitBuffer): boolean {
    const row = buf.currentRow();
    return !!row && row.text.startsWith('-');
  }

  /** Map the diff position onto a file line number for the given side. */
  private mapDiffLine(buf: MagitBuffer, hunkSec: Section, side: 'left' | 'right'): number | undefined {
    const header = hunkSec.header;
    const m = /^@@ -(\d+),?\d* \+(\d+),?\d*/.exec(header);
    if (!m) return undefined;
    const v = hunkSec.value as { hunk?: { diff: string } } | undefined;
    const body = v?.hunk?.diff.split('\n').slice(1) ?? [];
    // find how many body rows precede the current cursor within this hunk
    let offset = 0;
    let seenHeader = false;
    for (const r of buf.rows) {
      if (r.section === hunkSec && r.text.startsWith('@@')) { seenHeader = true; continue; }
      if (!seenHeader || r.section !== hunkSec) continue;
      if (buf.rows[buf.cursor] === r) break;
      offset++;
    }
    let oldLine = parseInt(m[1]!), newLine = parseInt(m[2]!), result: number | undefined;
    for (let i = 0; i < body.length; i++) {
      const l = body[i]!;
      if (i === offset) {
        result = side === 'left'
          ? (l.startsWith('+') ? undefined : oldLine)
          : (l.startsWith('-') ? undefined : newLine);
        break;
      }
      if (l.startsWith('-')) oldLine++;
      else if (l.startsWith('+')) newLine++;
      else { oldLine++; newLine++; }
    }
    return result;
  }

  /** Left/right revisions backing the current diff buffer ([MAP:visit]). */
  private diffSideRevs(buf: MagitBuffer): [string | undefined, string | undefined] {
    const revs = (buf.meta.revs as string[] | undefined);
    if (revs && revs.length >= 2) return [revs[0], revs[1]];
    const range = buf.meta.range as string | undefined;
    if (range) {
      const sep = range.includes('...') ? '...' : '..';
      const [a, b] = range.split(sep);
      if (a && b) return [a, b];
      if (b) return [undefined, b];
      if (a) return [`${a}^`, a];
    }
    return [undefined, undefined];
  }

  // ---------- editor handoff ([MAP:editor] tracer primitive) ----------

  /** Resolve the external editor per git's chain; error+hint when the
   * chain ends on a binary that cannot run (no built-in fallback). */
  resolveEditor(): { cmd: string } | { error: string } {
    const cmd = resolveEditorCommand(process.env, k => this.ctx.config(k));
    if (!editorBinaryExists(cmd)) return { error: `Cannot run editor "${cmd}" (${EDITOR_HINT})` };
    return { cmd };
  }

  /**
   * Suspend the TUI, spawn an external editor on FILE (the same file git
   * would use), resume. Returns false when the editor is missing or exited
   * non-zero — the operation then cancels. No built-in fallback exists.
   */
  async editFileWithGit(file: string, opts: { line?: number } = {}): Promise<boolean> {
    const resolved = this.resolveEditor();
    if (!('cmd' in resolved)) { this.statusMessage = resolved.error; this.draw(); return false; }
    const abs = require('path').isAbsolute(file) ? file : require('path').join(this.repoRoot, file);
    this.leaveScreen();
    let code: number;
    try {
      code = runEditorOnFile(resolved.cmd, abs, { cwd: this.repoRoot, line: opts.line });
    } finally {
      this.enterScreen();
    }
    if (code < 0) {
      this.statusMessage = `Cannot run editor "${resolved.cmd}" (${EDITOR_HINT})`;
      this.draw();
      return false;
    }
    return code === 0;
  }

  /**
   * Run git letting it compose its message/todo in an external editor
   * (`git commit` without -m, `git merge --edit`, rebase todo sessions).
   * The resolved chain is pinned as GIT_EDITOR so a missing editor fails
   * with our hint before git starts.
   */
  async runGitWithEditor(args: string[], env: Record<string, string> = {}): Promise<number> {
    const resolved = this.resolveEditor();
    if (!('cmd' in resolved)) {
      this.statusMessage = resolved.error;
      this.draw();
      return 128;
    }
    this.leaveScreen();
    let code: number;
    try {
      code = await this.ctx.interactive(this.ctx.executable, args, {
        env: { ...env, GIT_EDITOR: resolved.cmd },
      });
    } finally {
      this.enterScreen();
    }
    return code;
  }

  /** Render the staged diff immediately BEFORE launching $EDITOR
   * ([MAP:editor] single-pane divergence). */
  private showStagedDiffBeforeEditor(): void {
    const staged = this.repo.indexChanges.length > 0;
    if (staged) this.showDiff('staged', ['--cached'], { title: 'Staged changes (while committing)' });
    else if (this.repo.workingTreeChanges.length > 0) this.showDiff('unstaged', ['--no-color'], { title: 'Unstaged changes (while committing)' });
  }

  /** Suspend the TUI and edit the worktree file ($EDITOR handoff). */
  async editWorktreeFile(file: string, line?: number): Promise<void> {
    const fs = require('fs');
    const path = require('path');
    const abs = path.isAbsolute(file) ? file : path.join(this.repoRoot, file);
    if (!fs.existsSync(abs)) { this.statusMessage = `Not a worktree file: ${file}`; this.draw(); return; }
    const ok = await this.editFileWithGit(abs, { line });
    await this.refreshCurrentAndStatus();
    if (ok !== false) {
      this.statusMessage = `Edited ${file}`;
      if (!this.diff3HintShown && unmergedFiles(this.ctx).length > 0) {
        this.diff3HintShown = true;
        this.statusMessage += ' — Tip: set merge.conflictStyle=diff3 to see the base version';
      }
    }
    this.draw();
  }

  // ---------- secondary buffers ([MAP:views]) ----------
  openViewBuffer(b: MagitBuffer): void {
    b.repoRoot = b.repoRoot || this.repoRoot;
    this.views.open(b);
    this.draw();
  }

  /** Internal read-only blob pager ([MAP:visit]); locked REV:FILE view. */
  openBlob(rev: string, file: string, line?: number): void {
    const root = this.currentCommandRoot();
    const existing = this.views.all.find(b => b.meta.kind === 'blob' && b.repoRoot === root && b.meta.rev === rev && b.meta.file === file);
    if (existing) {
      this.views.raise(existing);
      if (line !== undefined) this.blobGotoLine(existing, line);
      this.draw();
      return;
    }
    const shortRev = rev.length > 10 ? rev.slice(0, 7) : rev;
    const spec: ViewSpec = { mode: 'blob', value: `${shortRev}:${file}`, locked: true };
    const b = new MagitBuffer({ name: 'blob', title: `Blob ${shortRev}:${file}` }, bufferName(spec, root, new Set()));
    b.repoRoot = root;
    b.meta.kind = 'blob';
    b.meta.locked = true;
    b.meta.rev = rev;
    b.meta.file = file;
    this.openBlobInto(b, rev, file);
    if (line !== undefined) this.blobGotoLine(b, line);
    this.views.open(b);
  }

  private openBlobInto(b: MagitBuffer, rev: string, file: string): void {
    // `:path` is Git's index-object spelling and already includes FILE.
    const object = rev.startsWith(':') ? rev : `${rev}:${file}`;
    const r = this.ctx.run(['show', object]);
    const text = r.code === 0 ? r.stdout : `(cannot read ${rev}:${file})`;
    setTextLines(b, text.split('\n'), 'blob');
    b.meta.rev = rev;
    b.meta.file = file;
  }

  private blobGotoLine(b: MagitBuffer, line: number): void {
    b.cursor = Math.min(Math.max(0, line - 1), Math.max(0, b.height - 1));
  }

  /** Blob history navigation: p = older blob, n = newer ([MAP:visit]). */
  async blobNavigate(older: boolean): Promise<void> {
    const b = this.buffer;
    const file = String(b.meta.file ?? '');
    const rev = String(b.meta.rev ?? 'HEAD');
    const r = this.ctx.run(['rev-list', '--all', '--', file]);
    if (r.code !== 0 || !r.stdout.trim()) { this.statusMessage = 'No blob history'; this.draw(); return; }
    const history = r.stdout.trim().split('\n');
    const baseRev = rev.startsWith(':') ? undefined : rev.split(':', 1)[0];
    const fullRev = baseRev ? this.ctx.revParse(baseRev) : undefined;
    let idx = fullRev ? history.findIndex(h => h === fullRev) : -1;
    if (idx < 0 && baseRev) idx = history.findIndex(h => h.startsWith(baseRev));
    if (rev.startsWith(':')) idx = 0; // index pseudo-rev sits at the top
    const nextIdx = older ? idx + 1 : idx - 1;
    if (nextIdx < 0) { this.statusMessage = 'No newer blob'; this.draw(); return; }
    if (nextIdx >= history.length) { this.statusMessage = 'No previous blob'; this.draw(); return; }
    const target = history[nextIdx]!;
    this.openBlobInto(b, target, file);
    const shortRev = target.slice(0, 7);
    const spec: ViewSpec = { mode: 'blob', value: `${shortRev}:${file}`, locked: true };
    b.name = bufferName(spec, this.repoRoot, new Set());
    b.mode.title = `Blob ${shortRev}:${file}`;
    this.statusMessage = `${older ? 'Previous' : 'Next'} blob: ${shortRev}:${file}`;
    await this.rebuildView(b);
    this.draw();
  }

  /** Blame the blob/file at point (addition style). */
  async openBlame(
    rev: string,
    file: string,
    style = this.blameStyle(),
    kind: BlameKind = 'addition',
    extraArgs: string[] = [],
  ): Promise<void> {
    const root = this.currentCommandRoot();
    const r = this.ctx.run(this.blameGitArgs(rev, file, kind, extraArgs));
    if (r.code !== 0) { this.statusMessage = 'Blame failed'; this.draw(); return; }
    const spec: ViewSpec = { mode: 'blame', value: `${rev.slice(0, 7)}:${file}`, locked: true };
    const b = new MagitBuffer({ name: 'blame', title: `Blame ${file}` }, bufferName(spec, root, new Set()));
    b.repoRoot = root;
    b.meta.kind = 'blame';
    b.meta.rev = rev;
    b.meta.file = file;
    b.meta.blameStyle = style;
    b.meta.blameKind = kind;
    b.meta.blameArgs = extraArgs;
    b.setRoot(buildBlameSections(parseBlamePorcelain(r.stdout), file, rev, style));
    this.openViewBuffer(b);
  }

  private blameStyle(): BlameStyle {
    const value = this.ctx.config('tsmagit.blame-style');
    return value === 'lines' || value === 'highlight' ? value : 'headings';
  }

  private blameEchoStyle(): BlameStyle {
    const value = this.ctx.config('tsmagit.blame-echo-style');
    return value === 'headings' || value === 'highlight' || value === 'lines' ? value : 'lines';
  }

  private blameGitArgs(rev: string, file: string, kind: BlameKind, extraArgs: string[] = []): string[] {
    const flags = extraArgs.filter(a => a.startsWith('-'));
    if (kind === 'addition' || kind === 'echo') return ['blame', '-p', ...flags, rev, '--', file];
    const resolved = this.ctx.revParse(rev) ?? rev;
    if (kind === 'removal') {
      const parent = this.ctx.revParse(`${resolved}^`);
      return ['blame', '-p', '--reverse', ...flags, `${parent ?? `${resolved}^`}..${resolved}`, '--', file];
    }
    // Reverse blame asks which later revision last retained each line.  A
    // tip revision has no later commit, so use its parent as the smallest
    // useful range rather than issuing an invalid REV..REV request.
    const tip = this.ctx.revParse('HEAD') ?? resolved;
    const range = resolved === tip ? `${resolved}^..${resolved}` : `${resolved}..${tip}`;
    return ['blame', '-p', '--reverse', ...flags, range, '--', file];
  }

  private moveBlameChunkSameCommit(direction: -1 | 1): void {
    const current = this.buffer.currentRow();
    const currentSection = current && enclosingSectionOfType(current, ['blame-chunk']);
    const hash = (currentSection?.value as { hash?: string } | undefined)?.hash;
    if (!hash) { this.statusMessage = 'No blame chunk at point'; this.draw(); return; }
    const indexes = this.buffer.rows
      .map((row, index) => ({ row, index }))
      .filter(x => x.row.sectionStart && x.row.section.type === 'blame-chunk'
        && (x.row.value as { hash?: string } | undefined)?.hash === hash)
      .map(x => x.index);
    const point = this.buffer.cursor;
    const next = direction > 0 ? indexes.find(i => i > point) : [...indexes].reverse().find(i => i < point);
    if (next === undefined) this.statusMessage = 'No more chunks from this commit';
    else this.buffer.cursor = next;
    this.draw();
  }

  /** Open a status view over another repository root (modules, clone). */
  async openForeignRepoStatus(root: string): Promise<void> {
    const normalizedRoot = require('path').resolve(root);
    if (normalizedRoot === require('path').resolve(this.repoRoot)) {
      this.views.raise(this.views.status);
      this.draw();
      return;
    }
    const probeCtx = new GitContext(normalizedRoot);
    probeCtx.executable = this.ctx.executable;
    const probe = probeCtx.run(['rev-parse', '--is-inside-work-tree']);
    if (probe.code !== 0) { this.statusMessage = `Not a repository: ${root}`; this.draw(); return; }
    const repoName = normalizedRoot.split('/').filter(Boolean).pop() ?? normalizedRoot;
    const existing = this.views.all.find(b => b.mode.name === 'status' && b.repoRoot === normalizedRoot);
    const b = existing ?? new MagitBuffer({ name: 'status', title: `Magit (${repoName})` }, `*magit-status: ${repoName}*`);
    b.repoRoot = normalizedRoot;
    b.meta.kind = 'status';
    this.foreignRepoCache.set(normalizedRoot, await internalMagitStatus(normalizedRoot, {
      executable: probeCtx.executable,
    }));
    await this.rebuildForeignStatus(b);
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

  // ---------- diff buffers ----------

  /** Open a persistent diff view parsed into file/hunk sections. */
  showDiff(kind: DiffType, args: string[], opts: { title?: string; revs?: string[]; range?: string; fileFilter?: string[]; extraArgs?: string[] } = {}): void {
    const root = this.currentCommandRoot();
    const existing = this.findUnlockedByKind('diff', root);
    const extraArgs = [...opts.extraArgs ?? [], ...this.refreshDefaults.diff.filter(a => !(opts.extraArgs ?? []).includes(a))];
    if (existing) {
      existing.meta.kind = 'diff';
      existing.meta.diffType = kind;
      existing.meta.args = args;
      existing.meta.extraArgs = extraArgs;
      existing.meta.revs = opts.revs;
      existing.meta.range = opts.range;
      existing.meta.fileFilter = opts.fileFilter;
      existing.mode.title = opts.title ?? 'Diff';
      this.rebuildDiffBuffer(existing);
      this.views.raise(existing);
      this.draw();
      return;
    }
    const spec: ViewSpec = { mode: 'diff', value: opts.title ?? kind };
    const b = new MagitBuffer({ name: 'diff', title: opts.title ?? 'Diff' }, bufferName(spec, root, new Set()));
    b.repoRoot = root;
    b.meta.kind = 'diff';
    b.meta.diffType = kind;
    b.meta.args = args;
    b.meta.extraArgs = extraArgs;
    b.meta.revs = opts.revs;
    b.meta.range = opts.range;
    b.meta.fileFilter = opts.fileFilter;
    b.meta.context = 3;
    this.rebuildDiffBuffer(b);
    this.openViewBuffer(b);
  }

  private findUnlockedByKind(kind: string, repoRoot = this.currentCommandRoot()): MagitBuffer | undefined {
    return this.views.all.find(b => b.meta.kind === kind && b.repoRoot === repoRoot && !b.meta.locked);
  }

  /** Parsed diff view over raw git args — no session default injection
   * (used by merge preview, where diff arguments are rejected). */
  private showRawDiff(title: string, revArgs: string[]): void {
    const root = this.currentCommandRoot();
    const spec: ViewSpec = { mode: 'diff', value: title };
    const b = new MagitBuffer({ name: 'diff', title }, bufferName(spec, root, new Set()));
    b.repoRoot = root;
    b.meta.kind = 'diff';
    b.meta.diffType = 'range';
    b.meta.args = revArgs;
    b.meta.extraArgs = [];
    b.meta.context = 3;
    this.rebuildDiffBuffer(b);
    this.openViewBuffer(b);
  }

  private diffGitArgs(b: MagitBuffer): string[] {
    const extra = (b.meta.extraArgs as string[]) ?? [];
    const refine = b.meta.refineHunk === true ? ['--word-diff=plain'] : [];
    const ctx = b.meta.context as number | undefined;
    const contextArg = ctx !== undefined && ctx !== 3 ? ['-U', String(ctx)] : [];
    const args = ['diff', ...refine, ...contextArg, ...extra, ...(b.meta.args as string[]), '--no-color'];
    const filter = (b.meta.fileFilter as string[] | undefined) ?? [];
    if (filter.length > 0 && !args.includes('--')) args.push('--', ...filter);
    return args;
  }

  private diffRenderOptions(b: MagitBuffer): import('../buffers/diffView').DiffRenderOptions {
    const bool = (key: string, fallback: boolean): boolean => {
      const value = this.ctx.config(key);
      return value === undefined ? fallback : ['t', 'true', '1'].includes(value);
    };
    const width = Number(this.ctx.config('tsmagit.diff-tab-width') ?? 0);
    const statArgs = this.diffGitArgs(b).filter(a => a !== '--no-color');
    const delimiter = statArgs.indexOf('--');
    if (delimiter >= 0) statArgs.splice(delimiter, 0, '--stat');
    else statArgs.push('--stat');
    const extraStat = this.ctx.config('tsmagit.diff-extra-stat-arguments')
      ?.split(/\s+/).filter(Boolean) ?? [];
    if (extraStat.length > 0) {
      const statDelimiter = statArgs.indexOf('--');
      statArgs.splice(statDelimiter >= 0 ? statDelimiter : statArgs.length, 0, ...extraStat);
    }
    return {
      highlightTrailing: bool('tsmagit.diff-highlight-trailing', true),
      highlightIndentation: bool('tsmagit.diff-highlight-indentation', false),
      useIndicatorFaces: bool('tsmagit.diff-use-indicator-faces', false),
      fontifyHunk: b.meta.fontifyHunk === true,
      tabWidth: Number.isFinite(width) && width > 0 ? width : undefined,
      statLines: bool('tsmagit.diff-show-stat', false) || b.meta.showStat === true
        ? this.ctx.run(statArgs).stdout
          .split('\n').filter(Boolean)
        : undefined,
    };
  }

  private rebuildDiffBuffer(b: MagitBuffer): void {
    const args = this.diffGitArgs(b);
    const r = this.ctx.run(args);
    const files: ParsedFile[] = parseDiffText(r.stdout || '');
    b.setRoot(buildDiffSections(files, (b.meta.diffType as DiffType) ?? 'range', this.diffRenderOptions(b)));
  }

  /** Apply refreshed args from the D/L transients onto the current buffer. */
  applyRefreshArgs(args: string[]): void {
    const b = this.buffer;
    const kind = b.mode.name === 'log' || b.mode.name === 'log-select' ? 'log' : 'diff';
    if (b === this.views.status) {
      // status: commit-count knob drives Recent commits; diff-ish toggles are
      // remembered for the next D seeding (file sections honor -U via git)
      const n = /-n(\d+)/.exec(args.join(' '));
      if (n) this.statusOpts.logSectionCount = parseInt(n[1]!);
      const diffish = args.filter(a => /^-(w|b|M|C|U)/.test(a));
      if (diffish.length) b.meta.diffExtraArgs = diffish;
      else b.meta.logExtraArgs = [...args];
      this.refreshDefaults.log = [...args];
      void this.refreshCurrentAndStatus();
      return;
    }
    const nLimit = /-n(\d+)/.exec(args.join(' '));
    const contextArg = args.find(a => a === '-U0' || a === '-U5');
    if (kind === 'diff') {
      const rest = args.filter(a => a !== contextArg);
      if (contextArg) b.meta.context = parseInt(contextArg.slice(2));
      const prevExtra = (b.meta.extraArgs as string[]) ?? [];
      b.meta.extraArgs = [...new Set([...rest, ...prevExtra])];
    } else {
      if (nLimit) b.meta.limit = parseInt(nLimit[1]!);
      const prevExtra = (b.meta.extraArgs as string[]) ?? [];
      b.meta.extraArgs = [...new Set([...args, ...prevExtra])];
    }
    void this.rebuildView(b);
    this.statusMessage = `Refreshed with new arguments (${kind})`;
    this.draw();
  }

  /** The dwim decision table (ticket 19 port, first match wins). */
  async diffDwim(): Promise<void> {
    const buf = this.buffer;
    const row = buf.currentRow();
    const secTypes = row ? row.path.filter(s => !s.isRoot).map(s => s.type) : [];
    // 1: region selecting >=2 commits/branches -> last..first
    if (buf.hasRegion()) {
      const sel = buf.siblingSectionsInRegion();
      if ('sections' in sel && sel.sections.length >= 2) {
        const types = sel.sections.map(s => s.type);
        if (types.every(t => t === 'commit' || t === 'branch')) {
          const vals = sel.sections.map(s => this.sectionRev(s)!);
          if (vals.every(Boolean)) {
            return this.showDiff('range', [`${vals[vals.length - 1]}..${vals[0]}`], { range: `${vals[vals.length - 1]}..${vals[0]}`, title: `Diff range ${vals[vals.length - 1]}..${vals[0]}` });
          }
        }
      }
    }
    // 2: stash section -> stash show
    if (secTypes.includes('stash')) {
      const st = enclosingSectionOfType(row, ['stash'])?.value as { index?: number } | undefined;
      if (st && typeof st.index === 'number') return this.showStash(st.index);
    }
    // 3: log/revision buffer showing one revision -> rev^..rev
    if ((buf.meta.kind === 'log' || buf.meta.kind === 'revision') && secTypes.includes('commit')) {
      const c = this.commitAtPoint();
      if (c) return this.showDiff('commit', [`${c}^..${c}`], { revs: [`${c}^`, c], range: `${c}^..${c}`, title: `Diff ${c.slice(0, 7)}` });
    }
    // 4: inside an existing diff buffer -> re-show its own comparison
    if (buf.meta.kind === 'diff') {
      return this.rebuildView(buf);
    }
    // 5-6: unstaged/staged sections or files
    if (secTypes.includes('untracked') || secTypes.includes('unstaged')) return this.showDiff('unstaged', ['--no-color'], { title: 'Unstaged changes' });
    if (secTypes.includes('staged')) return this.showDiff('staged', ['--cached'], { title: 'Staged changes' });
    // 7: unmerged section -> combined diff
    if (secTypes.includes('unmerged')) return this.showDiff('unmerged', ['--cc'], { title: 'Unmerged changes' });
    if (secTypes.includes('module')) {
      const module = enclosingSectionOfType(row, ['module'])?.value as { path?: string } | undefined;
      if (module?.path) {
        return this.showDiff('worktree', ['HEAD', '--', module.path], {
          fileFilter: [module.path],
          title: `Submodule ${module.path}`,
        });
      }
    }
    // 8-9: unpushed/unpulled -> three-dot ranges
    if (secTypes.includes('unpushed-pushremote') || secTypes.includes('unpushed')) {
      const pushRef = this.pushRemoteName() ? `${this.pushRemoteName()}/${this.repo.HEAD?.name}` : undefined;
      const upstreamRef = this.repo.HEAD?.upstream ? `${this.repo.HEAD.upstream.remote}/${this.repo.HEAD.upstream.name}` : undefined;
      const other = pushRef ?? upstreamRef;
      if (other) return this.showDiff('range', [`${other}...HEAD`], { range: `${other}...HEAD`, title: `Unpushed vs ${other}` });
    }
    if (secTypes.includes('unpulled') || secTypes.includes('unpulled-pushremote')) {
      const upstreamRef = this.repo.HEAD?.upstream ? `${this.repo.HEAD.upstream.remote}/${this.repo.HEAD.upstream.name}` : undefined;
      if (upstreamRef) return this.showDiff('range', [`HEAD...${upstreamRef}`], { range: `HEAD...${upstreamRef}`, title: `Unpulled vs ${upstreamRef}` });
    }
    // 10: branch sections (refs buffer)
    if (secTypes.includes('branch')) {
      const bs = enclosingSectionOfType(row, ['branch']);
      const val = bs?.value as { ref?: { name?: string }; kind?: string; ab?: unknown } | undefined;
      const name = val?.ref?.name;
      if (name) {
        if (val!.kind === 'local' && name !== this.repo.HEAD?.name) {
          return this.showDiff('range', [`HEAD...${name}`], { range: `HEAD...${name}`, title: `HEAD...${name}` });
        }
        if (val!.kind === 'remote') {
          return this.showDiff('range', [`HEAD...${name}`], { range: `HEAD...${name}`, title: `HEAD...${name}` });
        }
        const u = this.repo.HEAD?.upstream ? `${this.repo.HEAD.upstream.remote}/${this.repo.HEAD.upstream.name}` : undefined;
        if (u) return this.showDiff('range', [`${u}...HEAD`], { range: `${u}...HEAD`, title: `${u}...HEAD` });
        if (this.repo.workingTreeChanges.length > 0) return this.showDiff('unstaged', ['--no-color'], { title: 'Unstaged changes' });
        return this.showDiff('commit', [`${name}^..${name}`], { revs: [`${name}^`, name], range: `${name}^..${name}`, title: `Diff ${name}` });
      }
    }
    // 11-13: commit / file-in-commit / hunk-in-commit
    const commitHash = this.commitAtPoint();
    if (commitHash) {
      return this.showDiff('commit', [`${commitHash}^..${commitHash}`], { revs: [`${commitHash}^`, commitHash], range: `${commitHash}^..${commitHash}`, title: `Diff ${commitHash.slice(0, 7)}` });
    }
    // 14: individual stash line in the stashes list
    const stashRow = row && enclosingSectionOfType(row, ['stashes']);
    if (stashRow) {
      const line = row.text.match(/stash@\{(\d+)\}/);
      if (line) return this.showStash(parseInt(line[1]!));
    }
    // 16: bare invocation -> prompt for a range
    const range = await this.prompt('Diff for range (A..B)');
    if (range) return this.showDiff('range', [range], { range, title: `Diff range ${range}` });
  }

  private sectionRev(sec: Section): string | undefined {
    const v = sec.value as Record<string, unknown> | undefined;
    const c = v as Partial<Commit> | undefined;
    if (typeof c?.hash === 'string' && c.hash.length >= 7) return c.hash;
    const ref = v?.ref as { name?: string; commit?: string } | undefined;
    if (ref) return ref.commit ?? ref.name;
    return undefined;
  }

  showStash(index: number): void {
    const rev = `stash@{${index}}`;
    this.showDiff('stash', [`${rev}^`, rev], {
      range: `${rev}^..${rev}`,
      revs: [`${rev}^`, rev],
      title: rev,
    });
  }

  // ---------- log buffers ----------

  showLog(revArgs: string[], extraArgs: string[] = []): void {
    const root = this.currentCommandRoot();
    const merged = [...new Set([...extraArgs, ...this.refreshDefaults.log.filter(a => !extraArgs.includes(a))])];
    const spec: ViewSpec = { mode: 'log', value: revArgs.join(' ') || 'HEAD' };
    const existing = this.views.findUnlocked('log', root);
    const b = existing ?? new MagitBuffer({ name: 'log', title: 'Log' }, bufferName(spec, root, new Set()));
    b.repoRoot = root;
    b.meta.kind = 'log';
    b.meta.args = revArgs;
    b.meta.extraArgs = merged;
    b.meta.limit = Number(/-n(\d+)/.exec(merged.join(' '))?.[1] ?? 256);
    b.meta.margin = defaultMargin(this.ctx.config('tsmagit.log-margin') === 't');
    this.fillLogBuffer(b, revArgs, merged, b.meta.limit as number);
    if (existing) this.views.raise(existing);
    else this.openViewBuffer(b);
  }

  private async showMergedLog(): Promise<void> {
    const commit = this.commitAtPoint() ?? await this.pickRef('Log merge of commit', true);
    if (!commit) return;
    const branch = await this.pickBranch('Merged into');
    if (!branch) return;
    const merges = this.ctx.run(['rev-list', '--first-parent', '--merges', branch])
      .stdout.split('\n').map(s => s.trim()).filter(Boolean);
    const merge = merges.find(candidate => {
      const parent = this.ctx.revParse(`${candidate}^2`);
      return !!parent && this.ctx.run(['merge-base', '--is-ancestor', commit, parent]).code === 0;
    });
    if (merge) {
      this.showLog([`${merge}^1..${merge}`], ['--first-parent']);
      return;
    }
    const direct = this.ctx.run(['merge-base', '--is-ancestor', commit, branch]).code === 0;
    if (direct) {
      this.showLog([branch], ['--first-parent', '-n20']);
      return;
    }
    this.statusMessage = `Could not find when ${commit} was merged into ${branch}`;
    this.draw();
  }

  /** Selection log feeding interactive rebase / squash pick (Select from Log). */
  pickCommitViaLog(promptTitle: string): Promise<string | undefined> {
    return new Promise(resolve => {
      let settled = false;
      const finish = (hash?: string) => {
        if (settled) return;
        settled = true;
        this.views.bury();
        this.draw();
        resolve(hash);
      };
      const spec: ViewSpec = { mode: 'log-select', value: promptTitle };
      const b = new MagitBuffer({ name: 'log-select', title: promptTitle }, bufferName(spec, this.repoRoot, new Set()));
      b.repoRoot = this.repoRoot;
      b.meta.kind = 'log-select';
      b.meta.args = ['HEAD'];
      b.meta.extraArgs = [];
      this.fillLogBuffer(b, ['HEAD'], [], 50);
      this.views.open(b);
      this.statusMessage = `${promptTitle}: C-c C-c picks commit at point, C-c C-k aborts`;
      this.logSelect = { resolve: finish, cancel: () => finish(undefined) };
      this.draw();
    });
  }

  abortSelectLog(): void {
    if (!this.logSelect) return;
    const cancel = this.logSelect.cancel;
    this.logSelect = undefined;
    cancel();
  }

  /** Reflog shown as classified entry sections (Reflog row). */
  showReflogBuffer(title: string, ref?: string): void {
    const spec: ViewSpec = { mode: 'reflog', value: ref ?? 'HEAD' };
    const b = new MagitBuffer({ name: 'reflog', title }, bufferName(spec, this.repoRoot, new Set()));
    b.repoRoot = this.repoRoot;
    b.meta.kind = 'reflog';
    b.meta.value = ref;
    b.setRoot(buildReflogSections(fetchReflog(this.ctx, ref)));
    this.openViewBuffer(b);
  }

  showCherriesBuffer(): void {
    const headBranch = this.repo.HEAD?.name;
    const upstream = this.repo.HEAD?.upstream
      ? `${this.repo.HEAD.upstream.remote}/${this.repo.HEAD.upstream.name}`
      : undefined;
    if (!headBranch || !upstream) { this.statusMessage = 'No upstream configured'; this.draw(); return; }
    const spec: ViewSpec = { mode: 'cherry', value: upstream };
    const b = new MagitBuffer({ name: 'cherry', title: 'Cherries' }, bufferName(spec, this.repoRoot, new Set()));
    b.repoRoot = this.repoRoot;
    b.meta.kind = 'cherry';
    b.meta.upstream = upstream;
    b.meta.headBranch = headBranch;
    b.setRoot(buildCherrySections(upstream, headBranch, fetchCherries(this.ctx, upstream, headBranch)));
    this.openViewBuffer(b);
  }

  // ---------- revision buffer ----------

  /** Revision view: locked per-hash buffer with related-refs header. */
  showRevision(hash: string): void {
    const root = this.currentCommandRoot();
    const full = this.ctx.revParse(hash) ?? hash;
    const existingLocked = this.views.all.find(b => b.meta.kind === 'revision' && b.repoRoot === root && b.meta.lockedValue === full);
    if (existingLocked) { this.views.raise(existingLocked); this.draw(); return; }
    const spec: ViewSpec = { mode: 'revision', value: full.slice(0, 7), locked: true };
    const b = new MagitBuffer({ name: 'revision', title: `Revision ${full.slice(0, 7)}` }, bufferName(spec, root, new Set()));
    b.repoRoot = root;
    b.meta.kind = 'revision';
    b.meta.locked = true;
    b.meta.lockedValue = full;
    b.meta.args = [full];
    this.fillRevisionBuffer(b, full);
    this.openViewBuffer(b);
  }

  private fillRevisionBuffer(b: MagitBuffer, full: string): void {
    const root = new Section('root');
    const info = new Section('revision-info', '', full);
    info.hookName = 'magit-insert-revision-heading';
    const e = fetchLogEntries(this.ctx, ['-1', full])[0];
    if (e) {
      info.addLine(`${e.shortHash} ${e.refs.join(' ')} ${e.message}`.trimEnd());
      info.addLine(`Author: ${e.authorName ?? ''} <${''}>`);
      info.addLine(`Date:   ${e.authorDate ?? ''}`);
    }
    const parents = this.ctx.run(['rev-list', '--parents', '-n', '1', full]).stdout.trim().split(/\s+/).slice(1);
    if (parents.length > 0) info.addLine(`Parent${parents.length === 1 ? '' : 's'}: ${parents.join(' ')}`);
    root.addSection(info);
    const related = this.ctx.config('tsmagit.revision-insert-related-refs') ?? 't';
    if (related !== 'nil' && related !== 'false') {
      const containing = (prefix: string): string[] => this.ctx.run([
        'for-each-ref', '--contains', full, '--format=%(refname:short)', '--sort=refname', prefix,
      ]).stdout.split('\n').map(s => s.trim()).filter(Boolean);
      const localContaining = containing('refs/heads');
      const remoteContaining = containing('refs/remotes').filter(name => !name.endsWith('/HEAD'));
      const mergedLocals = this.ctx.run([
        'for-each-ref', '--merged', full, '--format=%(refname:short)', '--sort=refname', 'refs/heads',
      ]).stdout.split('\n').map(s => s.trim()).filter(Boolean);
      const names = related === 't'
        ? localContaining
        : related === 'all'
          ? [...localContaining, ...remoteContaining]
          : [...new Set([...localContaining, ...remoteContaining, ...mergedLocals])];
      const rel = new Section('revision-related',
        `Related refs: ${names.length ? names.join(', ') : 'none'}`);
      rel.hookName = 'magit-insert-revision-tag';
      root.addSection(rel);
    }
    const statR = this.ctx.run(['show', '--no-color', '--format=', '--stat', full]);
    if (statR.stdout.trim()) {
      const stat = new Section('stat', 'Changed files:');
      stat.hookName = 'magit-insert-revision-stat';
      for (const line of statR.stdout.split('\n').filter(l => l.trim())) {
        stat.addLine(line, { style: /^\s*[\w.~-]+\s+\|/.test(line) ? undefined : 'dim' });
      }
      root.addSection(stat);
    }
    const msgR = this.ctx.run(['show', '--no-color', '--no-patch', '--format=%B', full]);
    const msg = new Section('message', 'Message:');
    msg.hookName = 'magit-insert-revision-message';
    for (const line of msgR.stdout.replace(/\n$/, '').split('\n')) msg.addLine(line);
    root.addSection(msg);
    const patchR = this.ctx.run(['show', '--no-color', '--format=', '--patch', full]);
    const files = parseDiffText(patchR.stdout || '');
    const patchRoot = buildDiffSections(files, 'commit');
    for (const child of patchRoot.children[0]?.children ?? []) root.addSection(child);
    b.setRoot(root);
  }

  // ---------- references buffer (tracer) ----------

  showRefsBuffer(focus?: string, showCommitCount: RefsOpts['showCommitCount'] = 'branch'): void {
    const resolvedFocus = focus
      ?? this.repo.HEAD?.name
      ?? this.ctx.revParse('HEAD')?.slice(0, 7)
      ?? 'HEAD';
    const existing = this.views.all.find(b => b.meta.kind === 'refs' && !b.meta.locked);
    const b = existing ?? new MagitBuffer({ name: 'refs', title: 'Refs' }, bufferName({ mode: 'refs' }, this.repoRoot, new Set()));
    b.repoRoot = this.repoRoot;
    b.meta.kind = 'refs';
    b.meta.focus = resolvedFocus;
    b.meta.showCommitCount = showCommitCount;
    this.fillRefsBuffer(b);
    this.views.open(b);
    this.draw();
  }

  private fillRefsBuffer(b: MagitBuffer): void {
    const focus = String(b.meta.focus ?? this.repo.HEAD?.name ?? 'HEAD');
    const count = (b.meta.showCommitCount as RefsOpts['showCommitCount']) ?? 'branch';
    b.setRoot(buildRefsSections(this.repo, this.ctx, {
      focus, showCommitCount: count, hookNames: this.refsHookNames(),
    }));
  }

  // ---------- repository list ----------

  showRepoList(): void {
    const spec: ViewSpec = { mode: 'repolist' };
    const b = new MagitBuffer({ name: 'repolist', title: 'Repositories' }, bufferName(spec, this.repoRoot, new Set()));
    b.repoRoot = this.repoRoot;
    b.meta.kind = 'repolist';
    const paths = discoverRepositories(this.ctx);
    this.repoListEntries = buildRepoListEntries(this.ctx, paths);
    b.setRoot(buildRepoListSection(sortRepoEntries(this.repoListEntries, this.repoSortColumn, this.repoSortAscending)));
    this.openViewBuffer(b);
  }

  private repolistVisit(row: import('./section').Row): void {
    const e = row.value as RepoListEntry | undefined;
    if (!e) return;
    void this.openForeignRepoStatus(e.path).then(() => {
      this.statusMessage = `Status: ${e.name}`;
      this.draw();
    });
  }

  private repolistMark(row: import('./section').Row, marked: boolean): void {
    const e = row.value as RepoListEntry | undefined;
    if (!e) return;
    const entry = this.repoListEntries.find(x => x.path === e.path);
    if (entry) entry.marked = marked;
    void this.rebuildView(this.buffer);
    this.draw();
  }

  private async repolistFetch(): Promise<void> {
    const marked = this.repoListEntries.filter(e => e.marked);
    const targets = marked.length ? marked : this.repoListEntries;
    if (targets.length === 0) { this.statusMessage = 'No repositories'; this.draw(); return; }
    for (const t of targets) {
      await this.runStreaming('git', ['fetch', '--all'], t.path);
    }
    await this.rebuildView(this.buffer);
    this.draw();
  }

  private repolistCycleSort(): void {
    // Repository List sort ruling: a key cycles the sort column
    this.repoSortColumn = (this.repoSortColumn + 1) % 4;
    this.statusMessage = `Sort column: ${['mark', 'name', 'branch', 'path'][this.repoSortColumn]}`;
    void this.rebuildView(this.buffer);
    this.draw();
  }

  /** `o l` — populated-module list buffer (magit-list-submodules port).
   * Columns mirror magit-submodule-list-columns' readable set: Path,
   * Branch, Version, URL; the repolist count columns are omitted. */
  showSubmoduleList(): void {
    const rows = submoduleOps.listRows(this.ctx);
    const spec: ViewSpec = { mode: 'submodule-list', value: 'Modules' };
    const b = new MagitBuffer({ name: 'submodule-list', title: 'Modules' }, bufferName(spec, this.repoRoot, new Set()));
    b.repoRoot = this.repoRoot;
    b.meta.kind = 'text';
    const root = new Section('root');
    if (rows.length === 0) {
      const empty = new Section('submodule-list-empty', '(no populated submodules)');
      root.addSection(empty);
    } else {
      const width = (col: string[], header: string) =>
        Math.max(header.length, ...col.map(c => c.length));
      const paths = rows.map(r => r.path);
      const branches = rows.map(r => r.branch ?? '-');
      const versions = rows.map(r => r.version ?? '');
      const urls = rows.map(r => r.url ?? '');
      const wPath = width(paths, 'Path');
      const wBranch = width(branches, 'Branch');
      const header = new Section('submodule-list-header',
        `${'Path'.padEnd(wPath)}  ${'Branch'.padEnd(wBranch)}  ${'Version'.padEnd(width(versions, 'Version'))}  URL`);
      header.hookName = 'magit-submodule-list-columns';
      root.addSection(header);
      for (let i = 0; i < rows.length; i++) {
        const line = `${paths[i]!.padEnd(wPath)}  ${branches[i]!.padEnd(wBranch)}  ${versions[i]!.padEnd(width(versions, 'Version'))}  ${urls[i]}`;
        const sec = new Section('module', line, { path: paths[i] });
        sec.hookName = 'magit-insert-module';
        root.addSection(sec);
      }
    }
    b.setRoot(root);
    this.openViewBuffer(b);
  }

  // ---------- copy commands ([MAP:clipboard]) ----------

  /** Revision stack fed by C-w/M-w; consumed by revision-jumping flows. */
  revisionStack: Array<{ rev: string; repoRoot: string }> = [];

  /**
   * C-w — copy the section value (commits/branches/tags also push the
   * revision stack); an active region copies its text verbatim
   * (kill-ring-save analog); C-u + region inside a hunk strips the diff
   * marker and keeps only the added lines (the removed-line variant would
   * need a negative prefix, which the port lacks — recorded divergence).
   */
  async copySectionValue(cus: number): Promise<void> {
    const buf = this.buffer;
    let text: string | undefined;
    if (buf.hasRegion()) {
      const range = buf.regionRange()!;
      const inHunk = enclosingSectionOfType(buf.rows[range.from]!, ['hunk']);
      if (cus > 0 && inHunk) {
        text = buf.rows.slice(range.from, range.to + 1)
          .filter(r => r.text.startsWith('+'))
          .map(r => r.text.slice(1).replace(/\n$/, ''))
          .filter(l => l !== '')
          .join('\n');
      } else {
        text = buf.rows.slice(range.from, range.to + 1)
          .map(r => r.text.replace(/\n$/, '')).join('\n');
      }
    }
    if (text === undefined) {
      const row = buf.currentRow();
      const sec = row && enclosingSectionOfType(row, ['commit', 'branch', 'tag', 'file', 'stash']);
      const ref = sec?.value as { ref?: { name?: string; commit?: string } } | undefined;
      let rev = sec && (sec.type === 'branch' || sec.type === 'tag') && ref?.ref
        ? (cus > 0 ? ref.ref.commit ?? ref.ref.name : ref.ref.name ?? ref.ref.commit)
        : sec ? this.sectionRev(sec) : undefined;
      // status-hub commit lists are plain lines; commitAtPoint's hash
      // fallback still resolves them
      if (!rev) {
        const hash = this.commitAtPoint();
        if (hash && row && /\b[0-9a-f]{7,40}\b/.test(row.text)) {
          rev = hash;
        }
      }
      if (rev) {
        // branch/tag + prefix arg ⇒ tip revision instead of name [lisp]
        const out = cus > 0 ? this.ctx.revParse(rev) ?? rev : rev;
        this.revisionStack.push({ rev: this.ctx.revParse(out) ?? out, repoRoot: buf.repoRoot || this.repoRoot });
        text = out;
      } else {
        text = row?.text.trim() || undefined;
      }
    }
    if (!text) { this.statusMessage = 'Nothing at point to copy'; this.draw(); return; }
    const ok = clipboard.writeClipboard(this.ctx, text);
    const shown = text.length > 40 ? `${text.slice(0, 40)}…` : text;
    this.statusMessage = ok ? `Copied ${shown}` : `Copy disabled (tsmagit.clipboard-osc52): ${shown}`;
    this.draw();
  }

  /** M-w — copy the buffer's revision (+ revision stack push) [MAP:clipboard]. */
  copyBufferRevision(): void {
    const buf = this.buffer;
    if (buf.mode.name === 'blame') {
      const row = buf.currentRow();
      const sec = row && enclosingSectionOfType(row, ['blame-chunk']);
      const hash = (sec?.value as { hash?: string } | undefined)?.hash;
      if (hash) {
        const ok = clipboard.writeClipboard(this.ctx, hash);
        this.statusMessage = ok ? `Copied blame hash ${hash.slice(0, 7)}`
          : `Copy disabled (tsmagit.clipboard-osc52): ${hash.slice(0, 7)}`;
        this.draw();
        return;
      }
    }
    const candidates = [
      buf.meta.lockedValue as string | undefined,
      (buf.meta.revs as string[] | undefined)?.[1],
      (buf.meta.args as string[] | undefined)?.[0],
    ];
    let rev = candidates.find(c => typeof c === 'string' && c.length > 0);
    if (!rev) {
      const hash = this.commitAtPoint();
      rev = hash ? this.ctx.revParse(hash) ?? hash : undefined;
    }
    if (!rev) { this.statusMessage = 'This buffer has no revision'; this.draw(); return; }
    const full = this.ctx.revParse(rev) ?? rev;
    this.revisionStack.push({ rev: full, repoRoot: buf.repoRoot || this.repoRoot });
    const ok = clipboard.writeClipboard(this.ctx, full);
    this.statusMessage = ok ? `Copied revision ${full.slice(0, 7)}`
      : `Copy disabled (tsmagit.clipboard-osc52): ${full.slice(0, 7)}`;
    this.draw();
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

  private async fileForDispatch(): Promise<string | undefined> {
    return this.fileAtPoint() ?? await this.pickFile('File');
  }

  async pickCommit(prompt: string): Promise<string | undefined> {
    const hashes = this.repo.log.slice(0, 50).map(c => c.hash);
    const labels = this.repo.log.slice(0, 50).map(c => `${c.hash.slice(0, 7)} ${c.message}`);
    const picked = await this.pickFrom(labels, prompt, { fallbackDefault: labels[0] });
    if (!picked) return undefined;
    return hashes[labels.indexOf(picked)];
  }

  /** Tag name at point (tag-delete default [lisp]). */
  tagAtPoint(): string | undefined {
    const row = this.buffer.currentRow();
    if (!row) return undefined;
    const sec = enclosingSectionOfType(row, ['tag']);
    return (sec?.value as { ref?: { name?: string } } | undefined)?.ref?.name;
  }

  /** Worktree path at point (worktree move/delete/status default). */
  worktreeAtPoint(): string | undefined {
    const row = this.buffer.currentRow();
    if (!row) return undefined;
    const sec = enclosingSectionOfType(row, ['worktree']);
    return (sec?.value as { path?: string } | undefined)?.path;
  }

  /**
   * Module selection dwim ([lisp]): region-selected modules → them; module
   * at point → that; else undefined (the flow prompts; C-u ⇒ all suitable).
   */
  selectedModules(): string[] | undefined {
    const buf = this.buffer;
    if (buf.hasRegion()) {
      const sel = buf.siblingSectionsInRegion();
      if ('sections' in sel && sel.sections.length > 0 && sel.sections.every(s => s.type === 'module')) {
        const mods = sel.sections.map(s => (s.value as { path?: string })?.path ?? '').filter(Boolean);
        if (mods.length) return mods;
      }
    }
    const row = buf.currentRow();
    const sec = row && enclosingSectionOfType(row, ['module']);
    const p = (sec?.value as { path?: string } | undefined)?.path;
    return p ? [p] : undefined;
  }

  /** File at point for bundle verify/list-heads defaults. */
  fileAtPoint(): string | undefined {
    const change = this.changeInfoAtPoint()?.file;
    if (change) return change;
    const b = this.buffer;
    if (b.meta.kind === 'blob') return String(b.meta.file ?? '') || undefined;
    const row = b.currentRow();
    const m = row ? /([\w./-]+\.(?:bundle|pack))/.exec(row.text) : undefined;
    return m?.[1];
  }

  /** Notes transient variable infixes (c/C/d/D). */
  private async notesVar(variable: string, globalScope: boolean): Promise<void> {
    await this.run(() => misc.notesSetVariable(this.ctx, this.misc(), variable, globalScope));
  }

  /**
   * J — display any existing Magit buffer of the current repository without
   * refreshing (magit-display-repository-buffer port).
   */
  async displayRepositoryBuffer(): Promise<void> {
    const root = this.buffer.repoRoot || this.repoRoot;
    const mine = this.views.all.filter(b => b.repoRoot === root || b === this.views.status);
    const names = mine.map(b => b.name);
    const unique = [...new Set(names)];
    const picked = await this.pickFrom(unique, 'Display magit buffer',
      { fallbackDefault: unique.find(n => n.startsWith('*magit*')) });
    if (!picked) return;
    const target = mine.find(b => b.name === picked);
    if (target) {
      if (target === this.views.status && this.buffer === target) { this.draw(); return; }
      this.views.raise(target);
    }
    this.draw();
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
  const dir = findRepoRoot(repoPath ?? process.cwd());
  if (!dir) { console.error('fatal: not a git repository'); process.exit(1); }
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
