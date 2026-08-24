// Stash machinery (magit-stash.el port). Snapshot variants record the state
// WITHOUT mutating worktree/index (plumbing-built stash commits stored via
// `git stash store`); the apply ladder tries --index, falls back to --3way,
// and finally asks --3way vs --reject; pop drops only on complete success.
import * as fs from 'fs';
import * as path from 'path';
import { GitContext } from '../commands/context';

/** True while a merge conflict is unresolved (MERGE_HEAD present). */
export function mergeInProgress(ctx: GitContext): boolean {
  return fs.existsSync(path.join(ctx.repoRoot, '.git', 'MERGE_HEAD'));
}

export function unmergedFiles(ctx: GitContext): string[] {
  const r = ctx.run(['ls-files', '--unmerged']);
  return [...new Set(r.stdout.split('\n').filter(Boolean).map(l => {
    const tab = l.indexOf('\t');
    return tab >= 0 ? l.slice(tab + 1) : l;
  }))];
}

function tempIndexPath(ctx: GitContext): string {
  return path.join(ctx.repoRoot, '.git', 'tsmagit-snapshot-index');
}

/** Tree of the current worktree state via a throwaway index (no mutation). */
export function worktreeTree(ctx: GitContext): string | undefined {
  const tmp = tempIndexPath(ctx);
  try { fs.rmSync(tmp, { force: true }); } catch { /* fresh */ }
  try {
    // seed from HEAD so deletions are recorded by add -A
    if (ctx.run(['read-tree', 'HEAD'], undefined, { env: { GIT_INDEX_FILE: tmp } }).code !== 0) return undefined;
    if (ctx.run(['add', '-A'], undefined, { env: { GIT_INDEX_FILE: tmp } }).code !== 0) return undefined;
    const wt = ctx.run(['write-tree'], undefined, { env: { GIT_INDEX_FILE: tmp } });
    return wt.code === 0 ? wt.stdout.trim() : undefined;
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
  }
}

function currentBranchLabel(ctx: GitContext): string {
  return ctx.run(['branch', '--show-current']).stdout.trim() || '(detached)';
}

function headSubject(ctx: GitContext): string {
  return ctx.run(['show', '-s', '--format=%s', 'HEAD']).stdout.trim();
}

/**
 * Create a snapshot-style stash of scope without touching index/worktree.
 * Shape matches git's own stash commits so the apply ladder (--index etc.)
 * works: w_commit(parents = HEAD, index-commit).
 */
export function snapshotStash(
  ctx: GitContext,
  scope: 'both' | 'index' | 'worktree',
  message?: string,
): number {
  const head = ctx.revParse('HEAD');
  if (!head) return 1;
  const iT = ctx.run(['write-tree']);
  if (iT.code !== 0) return iT.code;
  let wTree = iT.stdout.trim();
  if (scope !== 'index') {
    const wtTree = worktreeTree(ctx);
    if (!wtTree) return 1;
    wTree = wtTree;
  }
  const branch = currentBranchLabel(ctx);
  const shortHead = head.slice(0, 7);
  const subject = headSubject(ctx);
  const iMsg = `index on ${branch}: ${shortHead} ${subject}`;
  const iCommit = ctx.run(['commit-tree', iT.stdout.trim(), '-p', head, '-m', iMsg]);
  if (iCommit.code !== 0) return iCommit.code;
  const msg = message ?? `WIP on ${branch}: ${shortHead} ${subject}`;
  const wCommit = ctx.run(['commit-tree', wTree, '-p', head, '-p', iCommit.stdout.trim(), '-m', msg]);
  if (wCommit.code !== 0) return wCommit.code;
  return ctx.run(['stash', 'store', '-m', msg, wCommit.stdout.trim()]).code;
}

/** Worktree tree seeded from BASETREE (usually the current index tree) plus
 * tracked modifications, optionally including untracked entries ([lisp]
 * magit-stash-worktree builds the W commit on top of the pre-stash index). */
function worktreeTreeFrom(ctx: GitContext, baseTree: string, includeUntracked: boolean): string | undefined {
  const tmp = tempIndexPath(ctx);
  try { fs.rmSync(tmp, { force: true }); } catch { /* fresh */ }
  try {
    if (ctx.run(['read-tree', baseTree], undefined, { env: { GIT_INDEX_FILE: tmp } }).code !== 0) return undefined;
    if (ctx.run(['add', includeUntracked ? '-A' : '-u'], undefined, { env: { GIT_INDEX_FILE: tmp } }).code !== 0) return undefined;
    const wt = ctx.run(['write-tree'], undefined, { env: { GIT_INDEX_FILE: tmp } });
    return wt.code === 0 ? wt.stdout.trim() : undefined;
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
  }
}

function stashLabel(ctx: GitContext): { branch: string; shortHead: string; subject: string; head: string } {
  const head = ctx.revParse('HEAD')!;
  return {
    branch: currentBranchLabel(ctx),
    shortHead: head.slice(0, 7),
    subject: headSubject(ctx),
    head,
  };
}

/**
 * Index-only stash ([lisp] magit-stash-index): records the staged changes,
 * then reverse-applies them from BOTH index and worktree; unstaged and
 * untracked changes stay put. The worktree reverse-apply runs before the
 * store and can fail when unstaged edits overlap the staged hunks.
 */
export function stashIndexOnly(ctx: GitContext, message?: string): void {
  const staged = ctx.run(['diff', '--cached', '--no-color']);
  if (!staged.stdout.trim()) throw new Error('No staged changes to save');
  const label = stashLabel(ctx);
  const iT = ctx.run(['write-tree']);
  if (iT.code !== 0) throw new Error('Cannot save the current index state');
  const iTree = iT.stdout.trim();
  const iMsg = `index on ${label.branch}: ${label.shortHead} ${label.subject}`;
  const iCommit = ctx.run(['commit-tree', iTree, '-p', label.head, '-m', iMsg]);
  if (iCommit.code !== 0) throw new Error('Cannot save the current index state');
  const msg = message ?? `WIP on ${label.branch}: ${label.shortHead} ${label.subject}`;
  const wCommit = ctx.run(['commit-tree', iTree, '-p', label.head, '-p', iCommit.stdout.trim(), '-m', msg]);
  if (wCommit.code !== 0) throw new Error('Cannot save the current worktree state');
  // reverse the staged patch out of the worktree first; a dirty overlap
  // aborts the whole operation with nothing stored ([lisp] "can fail")
  const wt = ctx.run(['apply', '--reverse', '--ignore-space-change', '-'], staged.stdout);
  if (wt.code !== 0) throw new Error('Cannot reverse staged changes in the worktree');
  const stored = ctx.run(['stash', 'store', '-m', msg, wCommit.stdout.trim()]);
  if (stored.code !== 0) throw new Error('Cannot save the current worktree state');
  ctx.run(['apply', '--reverse', '--cached', '--ignore-space-change', '-'], staged.stdout);
}

/**
 * Unstaged-only stash ([lisp] magit-stash-worktree): records the working
 * tree changes, then restores the worktree from the index (`checkout -- .`),
 * keeping the index intact. The stash's first parent is the pre-stash index
 * commit so its diff shows only the unstaged portion.
 */
export function stashWorktreeOnly(ctx: GitContext, message?: string, includeUntracked = false): void {
  const unstaged = ctx.run(['diff', '--no-color']);
  const untracked = includeUntracked
    ? ctx.run(['ls-files', '--others', '--exclude-standard']).stdout.split('\n').map(s => s.trim()).filter(Boolean)
    : [];
  if (!unstaged.stdout.trim() && untracked.length === 0) throw new Error('No unstaged changes to save');
  const label = stashLabel(ctx);
  const idxT = ctx.run(['write-tree']);
  if (idxT.code !== 0) throw new Error('Cannot save the current index state');
  const idxTree = idxT.stdout.trim();
  const preIdx = ctx.run(['commit-tree', idxTree, '-m', 'pre-stash index']);
  if (preIdx.code !== 0) throw new Error('Cannot save the current index state');
  const iMsg = `index on ${label.branch}: ${label.shortHead} ${label.subject}`;
  const iCommit = ctx.run(['commit-tree', idxTree, '-p', preIdx.stdout.trim(), '-m', iMsg]);
  if (iCommit.code !== 0) throw new Error('Cannot save the current index state');
  const wTree = worktreeTreeFrom(ctx, idxTree, includeUntracked);
  if (!wTree) throw new Error('Cannot save the current worktree state');
  const msg = message ?? `WIP on ${label.branch}: ${label.shortHead} ${label.subject}`;
  const parents = ['-p', preIdx.stdout.trim(), '-p', iCommit.stdout.trim()];
  const wCommit = ctx.run(['commit-tree', wTree, ...parents, '-m', msg]);
  if (wCommit.code !== 0) throw new Error('Cannot save the current worktree state');
  const stored = ctx.run(['stash', 'store', '-m', msg, wCommit.stdout.trim()]);
  if (stored.code !== 0) throw new Error('Cannot save the current worktree state');
  // keep='index': worktree snaps back to the index state; HEAD untouched
  if (ctx.run(['checkout', '--', '.']).code !== 0) throw new Error('Cannot restore the worktree');
  if (untracked.length > 0) ctx.run(['clean', '--force', '-d', '--', ...untracked]);
}

export type StashApplyMode = '--index' | 'plain' | '--3way' | '--reject' | 'cancel';
export interface StashAskUi {
  /** Resolve the final rung when unstaged changes block the apply:
   * stage-and-3way (s), reject (r), or cancel (c). Receives the blocking
   * file names for the prompt ([lisp] lists them above the choices). */
  (conflicts: string[]): Promise<'s' | 'r' | 'c' | undefined>;
}

/**
 * The apply ladder ([lisp] magit-stash--apply-1): try `stash apply --index`;
 * fall back to a plain `stash apply`; when unstaged/untracked changes in
 * stashed files still block it, either auto-`--3way` (no conflicts) or ask
 * the caller [s]tage+3way vs [r]eject vs [c]ancel.
 */
export async function applyStashLadder(
  ctx: GitContext,
  index: number,
  ask?: StashAskUi,
): Promise<{ code: number; mode: StashApplyMode }> {
  const ref = `stash@{${index}}`;
  let r = ctx.run(['stash', 'apply', '--index', ref]);
  if (r.code === 0) return { code: 0, mode: '--index' };
  r = ctx.run(['stash', 'apply', ref]);
  if (r.code === 0) return { code: 0, mode: 'plain' };
  // files touched by the stash that sit modified or untracked in the worktree
  const range = `${ref}^..${ref}`;
  const touched = ctx.run(['diff', '--name-only', range]).stdout.split('\n').map(s => s.trim()).filter(Boolean);
  const dirty = new Set([
    ...ctx.run(['diff', '--name-only']).stdout.split('\n').map(s => s.trim()).filter(Boolean),
    ...ctx.run(['ls-files', '--others', '--exclude-standard']).stdout.split('\n').map(s => s.trim()).filter(Boolean),
  ]);
  const conflicts = touched.filter(f => dirty.has(f));
  let arg: '--3way' | '--reject';
  if (conflicts.length === 0) {
    arg = '--3way';
  } else {
    if (!ask) return { code: r.code, mode: 'cancel' };
    const choice = await ask(conflicts);
    if (choice === 'c' || choice === undefined) return { code: r.code, mode: 'cancel' };
    arg = choice === 'r' ? '--reject' : '--3way';
  }
  const patch = ctx.run(['stash', 'show', '-p', ref]);
  if (patch.code !== 0) return { code: patch.code, mode: arg };
  if (arg === '--3way' && conflicts.length > 0) {
    // the [s] rung stages the blocking files so the 3-way merge lands
    ctx.run(['add', '--', ...conflicts]);
  }
  const applied = ctx.run(['apply', '--whitespace=nowarn', ...(arg === '--reject' ? ['--reject'] : ['--3way']), '-'], patch.stdout);
  return { code: applied.code, mode: arg };
}
