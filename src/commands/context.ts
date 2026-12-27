// Command execution layer: every transient command maps to git operations.
// Port of magit-*.el action functions.
import { execFileSync, spawn, SpawnSyncOptionsWithStringEncoding } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { constants as osConstants } from 'os';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Baseline prepended to every invocation (magit-git-global-arguments port):
 * uncolored machine-facing output, deterministic behavior. Never remove. */
export const GIT_GLOBAL_ARGUMENTS: string[] = [
  '--no-pager',
  '--literal-pathspecs',
  '-c', 'core.preloadIndex=true',
  '-c', 'log.showSignature=false',
  '-c', 'color.ui=false',
  '-c', 'color.diff=false',
  '-c', 'diff.noprefix=false',
  '-c', 'diff.mnemonicPrefix=false',
];

function signalExitCode(signal?: string | null): number {
  if (!signal) return 1;
  const number = osConstants.signals[signal as keyof typeof osConstants.signals];
  return 128 + (number ?? 1);
}

export interface InvocationRecord {
  program: 'git' | 'shell';
  args: string[];
  code: number;
  stdout: string;
  stderr: string;
  repoRoot: string;
  cwd: string;
  executable?: string;
  signal?: string;
}

export class GitContext {
  /** Git executable override knob (magit's magit-git-executable analog). */
  executable = 'git';
  /** Observer notified after every completed invocation (side-effect logging). */
  invocationObserver?: (rec: InvocationRecord) => void;

  constructor(public repoRoot: string) {}

  /** Run git synchronously (TUI is single-action at a time). */
  run(args: string[], input?: string, opts?: { cwd?: string; env?: Record<string, string> }): RunResult {
    const actualCwd = opts?.cwd ?? this.repoRoot;
    try {
      const o: SpawnSyncOptionsWithStringEncoding = {
        cwd: actualCwd,
        encoding: 'utf8',
        input: input ?? '',
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', ...opts?.env },
      };
      const r = execFileSync(this.executable, [...GIT_GLOBAL_ARGUMENTS, ...args], o);
      const res = { code: 0, stdout: r ?? '', stderr: '' };
      this.invocationObserver?.({ program: 'git', args, ...res, repoRoot: this.repoRoot, cwd: actualCwd, executable: this.executable });
      return res;
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
      const res = { code: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? err.message ?? 'failed' };
      this.invocationObserver?.({ program: 'git', args, ...res, repoRoot: this.repoRoot, cwd: actualCwd, executable: this.executable });
      return res;
    }
  }

  /** Run any shell command. */
  shell(cmd: string, cwd?: string): RunResult {
    try {
      const r = execFileSync('sh', ['-c', cmd], { cwd: cwd ?? this.repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const res = { code: 0, stdout: r ?? '', stderr: '' };
      this.invocationObserver?.({ program: 'shell', args: [cmd], ...res, repoRoot: this.repoRoot, cwd: cwd ?? this.repoRoot });
      return res;
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string };
      const res = { code: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
      this.invocationObserver?.({ program: 'shell', args: [cmd], ...res, repoRoot: this.repoRoot, cwd: cwd ?? this.repoRoot });
      return res;
    }
  }

  /** Run an interactive program (e.g. editor) by suspending the TUI. */
  async interactive(program: string, args: string[], opts?: { env?: Record<string, string> }): Promise<number> {
    return new Promise(resolve => {
      const child = spawn(program, args, {
        stdio: 'inherit',
        cwd: this.repoRoot,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...opts?.env },
      });
      child.on('close', (code, signal) => resolve(code ?? signalExitCode(signal)));
      child.on('error', () => resolve(127));
    });
  }

  config(key: string): string | undefined {
    const r = this.run(['config', key]);
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  setConfig(key: string, value: string): void {
    this.run(['config', key, value]);
  }

  revParse(rev: string): string | undefined {
    const r = this.run(['rev-parse', '--verify', rev]);
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  /** Run git and throw on non-zero exit (for run()-wrapped UI actions). */
  runChecked(args: string[], input?: string): RunResult {
    const r = this.run(args, input);
    if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || `git ${args[0]} failed (${r.code})`);
    return r;
  }

  gitVersion(): string {
    const r = this.run(['version']);
    return r.stdout.trim() || 'git unavailable';
  }

  toplevel(): string { return this.repoRoot; }
}
