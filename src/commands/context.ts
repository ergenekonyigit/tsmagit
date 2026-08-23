// Command execution layer: every transient command maps to git operations.
// Port of magit-*.el action functions.
import { execFileSync, spawn, SpawnSyncOptionsWithStringEncoding } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class GitContext {
  constructor(public repoRoot: string) {}

  /** Run git synchronously (TUI is single-action at a time). */
  run(args: string[], input?: string): RunResult {
    try {
      const opts: SpawnSyncOptionsWithStringEncoding = {
        cwd: this.repoRoot,
        encoding: 'utf8',
        input: input ?? '',
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' },
      };
      const r = execFileSync('git', args, opts);
      return { code: 0, stdout: r ?? '', stderr: '' };
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
      return { code: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? err.message ?? 'failed' };
    }
  }

  /** Run any shell command. */
  shell(cmd: string, cwd?: string): RunResult {
    try {
      const r = execFileSync('sh', ['-c', cmd], { cwd: cwd ?? this.repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      return { code: 0, stdout: r ?? '', stderr: '' };
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string };
      return { code: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
    }
  }

  /** Run an interactive program (e.g. editor) by suspending the TUI. */
  async interactive(program: string, args: string[]): Promise<number> {
    return new Promise(resolve => {
      const child = spawn(program, args, { stdio: 'inherit', cwd: this.repoRoot });
      child.on('close', c => resolve(c ?? 0));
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

  toplevel(): string { return this.repoRoot; }
}
