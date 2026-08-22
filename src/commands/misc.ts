// Ports of edamagit loggingCommands/taggingCommands/worktreeCommands/submodules etc.
import { gitRun } from '../git/runner';
import { Commit } from '../git/models';
import * as fs from 'fs';
import * as path from 'path';

export interface LogArgs {
  maxCount?: number;
  file?: string;
  refRange?: string;
  grep?: string;
  author?: string;
  all?: boolean;
  graph?: boolean;
  reverse?: boolean;
}

export async function getLog(root: string, args: LogArgs = {}): Promise<Commit[]> {
  const argv = ['log', '--format=%H%x00%h%x00%an%x00%ae%x00%aI%x00%s%x00%b%x00%P%x01'];
  if (args.maxCount) argv.push('-n', String(args.maxCount));
  if (args.graph) argv.push('--graph');
  if (args.all) argv.push('--all');
  if (args.reverse) argv.push('--reverse');
  if (args.grep) argv.push('--grep', args.grep);
  if (args.author) argv.push('--author', args.author);
  if (args.refRange) argv.push(args.refRange);
  if (args.file) argv.push('--', args.file);
  const { stdout } = await gitRun(root, argv);
  return stdout.replace(/\n$/, '').split('\x01').map(e => e.trim()).filter(Boolean).map(entry => {
    const [hash, shortHash, an, ae, ad, subject, body, parents] = entry.split('\x00');
    void shortHash;
    return { hash, message: subject ?? '', parents: (parents ?? '').split(' ').filter(Boolean), authorName: an, authorEmail: ae, authorDate: ad, body: body ?? '' };
  });
}

export async function commitShowDiff(root: string, hash: string): Promise<string> {
  const { stdout } = await gitRun(root, ['show', '--no-color', '--stat', '--patch', hash]);
  return stdout;
}

// ---- Tags (taggingCommands.ts) ----
export async function createTag(root: string, name: string, ref = 'HEAD', annotateMsg?: string): Promise<void> {
  const args = ['tag'];
  if (annotateMsg) { args.push('-a', name, '-m', annotateMsg, ref); }
  else args.push(name, ref);
  await gitRun(root, args);
}
export async function deleteTag(root: string, name: string): Promise<void> {
  await gitRun(root, ['tag', '-d', name]);
}
export async function pruneTags(root: string): Promise<void> {
  await gitRun(root, ['fetch', '--prune', '--prune-tags', 'origin']);
}

// ---- Worktrees (worktreeCommands.ts) ----
export async function worktreeAdd(root: string, dirPath: string, branch?: string): Promise<void> {
  const args = ['worktree', 'add', dirPath];
  if (branch) args.push(branch);
  await gitRun(root, args);
}
export async function worktreeDelete(root: string, dirPath: string): Promise<void> {
  await gitRun(root, ['worktree', 'remove', dirPath]);
}
export async function worktreeList(root: string): Promise<string[]> {
  const { stdout } = await gitRun(root, ['worktree', 'list']);
  return stdout.split('\n').filter(Boolean);
}

// ---- Submodules (submodulesCommands.ts) ----
export async function submoduleUpdate(root: string, init = false, recursive = false): Promise<void> {
  const args = ['submodule', 'update'];
  if (init) args.push('--init');
  if (recursive) args.push('--recursive');
  await gitRun(root, args);
}
export async function submoduleSync(root: string): Promise<void> {
  await gitRun(root, ['submodule', 'sync', '--recursive']);
}

// ---- Gitignore (ignoringCommands.ts) ----
export async function ignoreFile(root: string, fileGlob: string, global = false): Promise<void> {
  let target: string;
  if (global) {
    const { stdout } = await gitRun(root, ['config', '--global', 'core.excludesfile']);
    target = stdout.trim() || path.join(process.env.HOME ?? '~', '.gitignore_global');
  } else {
    target = path.join(root, '.gitignore');
  }
  fs.appendFileSync(target, `${fileGlob}\n`);
}

// ---- Bisect (bisectCommands.ts) ----
export async function bisectStart(root: string, bad?: string, good?: string): Promise<void> {
  const args = ['bisect', 'start'];
  if (bad) args.push(bad);
  if (good) args.push(good);
  await gitRun(root, args);
}
export async function bisectBad(root: string, ref?: string): Promise<void> {
  await gitRun(root, ['bisect', 'bad', ...(ref ? [ref] : [])]);
}
export async function bisectGood(root: string, ref?: string): Promise<void> {
  await gitRun(root, ['bisect', 'good', ...(ref ? [ref] : [])]);
}
export async function bisectSkip(root: string): Promise<void> {
  await gitRun(root, ['bisect', 'skip']);
}
export async function bisectReset(root: string): Promise<void> {
  await gitRun(root, ['bisect', 'reset']);
}
export async function bisectLog(root: string): Promise<string> {
  const { stdout } = await gitRun(root, ['bisect', 'log']);
  return stdout;
}
export async function bisectVisualize(root: string): Promise<void> {
  await gitRun(root, ['bisect', 'visualize']);
}

// ---- Notes ----
export async function notesAdd(root: string, ref: string, message: string): Promise<void> {
  await gitRun(root, ['notes', 'add', '-m', message, ref]);
}
export async function notesShow(root: string, ref: string): Promise<string> {
  const { stdout } = await gitRun(root, ['notes', 'show', ref]);
  return stdout;
}

// ---- Clone / init ----
export async function initRepo(dir: string): Promise<void> {
  await gitRun(dir, ['init']);
}
export async function cloneRepo(url: string, dir?: string): Promise<void> {
  const args = ['clone', url];
  if (dir) args.push(dir);
  await gitRun('.', args);
}
