// Worktree machinery: porcelain parsing, safety decisions and filesystem
// policy shared by the miscellaneous command flows.
import * as fs from 'fs';
import * as path from 'path';
import { GitContext } from '../commands/context';

export interface WorktreeEntry {
  path: string;
  head: string;
  branch?: string;
  bare: boolean;
  detached: boolean;
  locked?: string | true;
}

/** Parse `git worktree list --porcelain`; the first entry is the main tree. */
export function listWorktrees(ctx: GitContext): WorktreeEntry[] {
  const out: WorktreeEntry[] = [];
  let cur: Partial<WorktreeEntry> = {};
  for (const line of ctx.run(['worktree', 'list', '--porcelain']).stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (cur.path) out.push(cur as WorktreeEntry);
      cur = { path: line.slice('worktree '.length), bare: false, detached: false };
    } else if (line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).trim();
    else if (line === 'bare') cur.bare = true;
    else if (line === 'detached') cur.detached = true;
    else if (line === 'locked') cur.locked = true;
    else if (line.startsWith('locked ')) cur.locked = line.slice(7).trim();
  }
  if (cur.path) out.push(cur as WorktreeEntry);
  return out;
}

export function worktreePath(ctx: GitContext, value: string): string {
  return path.resolve(ctx.repoRoot, value);
}

export function stableWorktreeRoot(entries: WorktreeEntry[], fallback: string): string {
  return entries[0]?.path ?? fallback;
}

export function isPrimaryWorktree(entries: WorktreeEntry[], target: string): boolean {
  return entries.length > 0 && path.resolve(entries[0]!.path) === path.resolve(target);
}

export function worktreeDirty(ctx: GitContext, entry: WorktreeEntry): boolean {
  return fs.existsSync(entry.path)
    && ctx.run(['-C', entry.path, 'status', '--porcelain', '--untracked-files=all']).stdout.trim() !== '';
}

export interface WorktreeDeletePlan {
  verb: 'Delete' | 'Trash';
  prompt: string;
}

/** Plan deletion without touching the worktree or its gitdir. */
export function worktreeDeletePlan(
  ctx: GitContext, entries: WorktreeEntry[], entry: WorktreeEntry, dirty: boolean,
): WorktreeDeletePlan | undefined {
  if (isPrimaryWorktree(entries, entry.path)) {
    throw new Error(`Deleting ${entry.path} would delete the shared .git directory`);
  }
  if (entry.locked) {
    const reason = typeof entry.locked === 'string' ? ` [reason: ${entry.locked}]` : '';
    throw new Error(`Cannot delete locked ${entry.path}${reason}`);
  }
  if (!fs.existsSync(entry.path)) return undefined;
  const verb = ctx.config('tsmagit.delete-to-trash') === 't' ? 'Trash' : 'Delete';
  return {
    verb,
    prompt: `${verb} worktree "${entry.path.split('/').filter(Boolean).pop()}"${dirty ? ' despite uncommitted changes' : ''}? `,
  };
}

/** Remove a path according to the configured freedesktop-trash policy. */
export function removePathWithPolicy(ctx: GitContext, target: string): void {
  if (ctx.config('tsmagit.delete-to-trash') === 't') moveToTrash(target);
  else fs.rmSync(target, { recursive: true, force: true });
}

function moveToTrash(target: string): void {
  const dataHome = process.env.XDG_DATA_HOME
    ?? (process.env.HOME ? path.join(process.env.HOME, '.local', 'share') : undefined);
  if (!dataHome) throw new Error('Cannot locate the freedesktop Trash directory');
  const trash = path.join(dataHome, 'Trash');
  const files = path.join(trash, 'files');
  const info = path.join(trash, 'info');
  fs.mkdirSync(files, { recursive: true });
  fs.mkdirSync(info, { recursive: true });
  const base = path.basename(target);
  let name = base;
  let n = 1;
  while (fs.existsSync(path.join(files, name)) || fs.existsSync(path.join(info, `${name}.trashinfo`))) {
    name = `${base}.${n++}`;
  }
  fs.renameSync(target, path.join(files, name));
  const encodedPath = encodeURI(path.resolve(target));
  const deletionDate = new Date().toISOString().replace(/\.\d{3}Z$/, '');
  fs.writeFileSync(path.join(info, `${name}.trashinfo`),
    `[Trash Info]\nPath=${encodedPath}\nDeletionDate=${deletionDate}\n`);
}
