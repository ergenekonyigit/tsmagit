import { execFileSync, spawn, SpawnOptions } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { constants as osConstants } from 'os';
import { GIT_GLOBAL_ARGUMENTS } from '../commands/context';

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
  signal?: string;
}

export interface GitInvocation {
  program: 'git';
  repoRoot: string;
  cwd: string;
  executable: string;
  args: string[];
  code: number;
  stdout: string;
  stderr: string;
  signal?: string;
}

/** Observer for side-effect logging ([MAP:process]); set by the app shell. */
export let onGitRun: ((inv: GitInvocation) => void) | undefined;
export function setOnGitRun(fn: ((inv: GitInvocation) => void) | undefined): void {
  onGitRun = fn;
}

export class GitError extends Error {
  constructor(public result: GitResult, public args: string[]) {
    super(`git ${args.join(' ')} failed (${result.code}): ${result.stderr.trim()}`);
    this.name = 'GitError';
  }
}

export function findRepoRoot(startDir?: string): string | undefined {
  let dir = path.resolve(startDir ?? process.cwd());
  try {
    if (fs.statSync(dir).isFile()) dir = path.dirname(dir);
  } catch { /* let Git and the filesystem walk report the repository state */ }

  // Git's --show-toplevel knows about repository metadata directories that do
  // not contain a `.git` entry themselves, notably `.git/modules/<name>` for
  // an initialized submodule.  Resolve through Git first so launching from a
  // submodule gitdir opens that module rather than the superproject.
  try {
    const top = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (top) return path.resolve(top);
  } catch { /* fall back to the filesystem walk for ordinary repositories */ }

  while (true) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export type GitRunObserver = (invocation: GitInvocation) => void;

function signalExitCode(signal?: string): number {
  if (!signal) return 1;
  const number = osConstants.signals[signal as keyof typeof osConstants.signals];
  return 128 + (number ?? 1);
}

export function gitRun(
  repoRoot: string,
  args: string[],
  input?: string,
  executable = 'git',
  observer?: GitRunObserver,
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const opts: SpawnOptions = { cwd: repoRoot, env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' } };
    const child = spawn(executable, [...GIT_GLOBAL_ARGUMENTS, ...args], opts);
    let stdout = '', stderr = '';
    let completed = false;
    child.stdout!.on('data', d => (stdout += d));
    child.stderr!.on('data', d => (stderr += d));
    if (input !== undefined) child.stdin!.end(input); else child.stdin!.end();
    const finish = (code: number, signal?: string) => {
      if (completed) return;
      completed = true;
      const result = { stdout, stderr, code, ...(signal ? { signal } : {}) };
      observer?.({ program: 'git', repoRoot, cwd: repoRoot, executable, args, ...result });
      if (code === 0) resolve(result);
      else reject(new GitError(result, args));
    };
    child.on('error', error => {
      stderr ||= error.message;
      finish(127);
    });
    child.on('close', (code, signal) => {
      finish(code ?? signalExitCode(signal ?? undefined), signal ?? undefined);
    });
  });
}
