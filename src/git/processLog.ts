// Per-repo process log ([MAP:process]): last `magit-process-log-max` (=32)
// invocations, each one collapsible section; output streams inline as the
// section body. Exit code replaces the literal `run` marker, right-aligned
// 3 chars, green when 0 / red otherwise.
import { spawn } from 'child_process';
import { Section } from '../ui/section';
import { GIT_GLOBAL_ARGUMENTS, GitContext } from '../commands/context';

export interface ProcessEntry {
  id: number;
  program: 'git' | 'shell';
  /** For git: args after the subcommand list; for shell: [script]. */
  args: string[];
  /** Relative path prefix when cwd differed from topdir. */
  cwdRel?: string;
  state: 'running' | 'done';
  exitCode?: number;
  killed?: boolean;
  output: string[];
  stderrOnly?: boolean;
}

export function entryCommand(entry: ProcessEntry): string {
  return entry.program === 'shell' ? entry.args[0] ?? '' : ['git', ...entry.args].join(' ');
}

export function entryHeading(entry: ProcessEntry): string {
  const prefix = entry.cwdRel ? `${entry.cwdRel} ` : '';
  const marker = entry.state === 'running' ? 'run' : formatExit(entry);
  return `${prefix}${marker} ${entryCommand(entry)}`;
}

function formatExit(entry: ProcessEntry): string {
  const code = entry.exitCode ?? 0;
  return String(code).padStart(3);
}

export function exitFace(entry: ProcessEntry): string | undefined {
  if (entry.state !== 'done') return undefined;
  return (entry.exitCode ?? 0) === 0 ? 'process-ok' : 'process-ng';
}

const LOG_MAX_DEFAULT = 32;

export class ProcessLog {
  entries: ProcessEntry[] = [];
  max = LOG_MAX_DEFAULT;
  private nextId = 1;

  begin(program: 'git' | 'shell', args: string[], cwdRel?: string): ProcessEntry {
    const entry: ProcessEntry = { id: this.nextId++, program, args, cwdRel, state: 'running', output: [] };
    this.entries.push(entry);
    this.trim();
    return entry;
  }

  append(entry: ProcessEntry, chunk: string): void {
    if (!chunk) return;
    const parts = (entry.output.join('') + chunk).split('\n');
    const tail = parts.pop() ?? '';
    entry.output = [...parts, tail].filter((l, i, arr) => l !== '' || i < arr.length - 1);
  }

  finish(entry: ProcessEntry, exitCode: number): void {
    entry.state = 'done';
    entry.exitCode = exitCode;
    // drop trailing empty line artifact from split
    if (entry.output[entry.output.length - 1] === '') entry.output.pop();
  }

  /** Overflow trims the oldest half, never removing running processes. */
  trim(): void {
    while (this.entries.length > this.max) {
      const firstDone = this.entries.findIndex(e => e.state !== 'running');
      if (firstDone === -1) break;
      const half = Math.ceil(this.entries.length / 2);
      let removed = 0;
      for (let i = 0; i < this.entries.length && removed < half; ) {
        if (this.entries[i]!.state === 'running') { i++; continue; }
        this.entries.splice(i, 1);
        removed++;
      }
      if (removed === 0) break;
    }
  }

  running(): ProcessEntry[] { return this.entries.filter(e => e.state === 'running'); }

  clearFinished(): void {
    this.entries = this.entries.filter(e => e.state === 'running');
  }
}

/** magit-process-error-message-regexps (4.7.0). */
const ERROR_REGEXPS: RegExp[] = [
  /^\*ERROR\*: Canceled by user$/,
  /^(error|fatal|git): (.*)$/,
  /^(Cannot rebase:.*)$/,
];

export function scanErrorSummary(output: string[]): string | undefined {
  for (const line of output) {
    for (const re of ERROR_REGEXPS) {
      const m = re.exec(line.trimEnd());
      if (m) return m[2] ?? m[1] ?? m[0];
    }
  }
  return undefined;
}

/** Value runs (output consumed by tsmagit) are not logged; side-effect runs are. */
const VALUE_COMMANDS = new Set([
  'status', 'rev-parse', 'diff', 'log', 'show', 'ls-files', 'shortlog',
  'merge-base', 'describe', 'cat-file', 'for-each-ref', 'symbolic-ref',
  'var', 'check-ignore', 'name-rev', 'blame', 'rev-list', 'config',
  'cherry', 'ls-tree',
]);

export function shouldLogInvocation(program: 'git' | 'shell', args: string[]): boolean {
  if (program === 'shell') return true;
  const sub = args[0];
  if (!sub) return false;
  if (sub === 'stash') return !['list', 'show'].includes(args[1] ?? '');
  if (sub === 'worktree') return args[1] !== 'list';
  if (sub === 'reflog') return false;
  if (sub === 'remote') return !['-v', 'get-url'].includes(args[1] ?? '');
  return !VALUE_COMMANDS.has(sub);
}

const SIGNAL_NUMBERS: Record<string, number> = {
  SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGTERM: 15, SIGKILL: 9,
};

export interface SpawnHooks {
  onAppend?: (entry: ProcessEntry) => void;
  onStart?: (entry: ProcessEntry) => void;
  onSpawn?: (entry: ProcessEntry, child: import('child_process').ChildProcess) => void;
  /** Git executable override ([MAP:customizing]). */
  executable?: string;
}

/** Async streaming run recorded into the log (network ops stream without blocking). */
export function spawnLogged(
  ctx: GitContext,
  log: ProcessLog,
  program: 'git' | 'shell',
  args: string[],
  hooks: SpawnHooks & { signal?: AbortSignal } = {},
  cwd?: string,
): Promise<ProcessEntry> {
  const rel = relativeCwd(ctx.repoRoot, cwd);
  const entry = log.begin(program, program === 'shell' ? [args.join(' ')] : args, rel);
  hooks.onStart?.(entry);
  return new Promise(resolve => {
    const argv = program === 'shell'
      ? ['sh', '-c', entry.args[0] ?? '']
      : [hooks.executable ?? ctx.executable, ...GIT_GLOBAL_ARGUMENTS, ...args];
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: cwd ?? ctx.repoRoot,
      // GIT_TERMINAL_PROMPT=0 keeps network ops non-interactive ([MAP:process]):
      // git opens /dev/tty for credentials regardless of stdio plumbing
      env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' },
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    hooks.onSpawn?.(entry, child);
    const feed = (chunk: Buffer | string) => {
      log.append(entry, chunk.toString());
      hooks.onAppend?.(entry);
    };
    child.stdout!.on('data', feed);
    child.stderr!.on('data', feed);
    const done = (code: number) => {
      log.finish(entry, code);
      resolve(entry);
    };
    child.on('close', (code, signal) => {
      // Signal deaths report shell-style 128+N (SIGINT 130, SIGKILL 137, TERM 143)
      const sigNum = signal ? SIGNAL_NUMBERS[signal] : undefined;
      const exit = code ?? (sigNum !== undefined ? 128 + sigNum : 0);
      done(exit);
    });
    child.on('error', () => done(127));
  });
}

export function relativeCwd(topdir: string, cwd?: string): string | undefined {
  if (!cwd) return undefined;
  const t = topdir.endsWith('/') ? topdir : topdir + '/';
  if (cwd === topdir) return undefined;
  if (cwd.startsWith(t)) return cwd.slice(t.length);
  return undefined;
}

/** Build the `$` process-log view: one collapsible `process` section per entry. */
export function buildProcessSections(entries: ProcessEntry[], collapseSuccessNotVisible = true): Section {
  const root = new Section('root');
  const buf = new Section('processbuf', '');
  root.addSection(buf);
  if (entries.length === 0) buf.addLine('No Git processes have run yet', { style: 'dim' });
  for (const e of entries) {
    const sec = new Section('process', entryHeading(e), e);
    sec.hookName = 'magit-process-buffer';
    const styleForBody = e.state === 'done' && (e.exitCode ?? 0) !== 0 ? 'error' : undefined;
    for (const line of e.output) sec.addLine(line, { style: styleForBody });
    if (e.state === 'done' && (e.exitCode ?? 0) === 0 && e.output.length > 0 && collapseSuccessNotVisible) {
      sec.hidden = true;
    }
    buf.addSection(sec);
  }
  return root;
}
