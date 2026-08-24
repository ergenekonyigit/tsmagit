// Sequence operations: merge, rebase, cherry-pick, revert, reset.
import * as fs from 'fs';
import * as path from 'path';
import { GitContext } from './context';

// ---- merge (magit-merge.el) ----
export function mergePlain(ctx: GitContext, ref: string, extra: string[] = []): number {
  return ctx.run(['merge', ...extra, ref]).code;
}

/** Editmsg merge ([lisp]): forces --no-ff and opens the message editor. */
export function mergeEditmsg(ctx: GitContext, ref: string, extra: string[] = []): Promise<number> {
  return ctx.interactive('git', ['merge', '--no-ff', '--edit', ...extra, ref]);
}

export function mergeAbort(ctx: GitContext): number {
  return ctx.run(['merge', '--abort']).code;
}

export function mergePreview(ctx: GitContext, ref: string): string {
  return ctx.run(['merge-tree', $(ctx, 'HEAD'), ref]).stdout || ctx.run(['merge', '--no-commit', '--no-ff', ref]).stdout;
}

function $(ctx: GitContext, rev: string): string { return ctx.revParse(rev) ?? rev; }

// ---- rebase (magit-sequence.el) ----
export function rebaseOnto(ctx: GitContext, upstream: string, extra: string[] = []): number {
  return ctx.run(['rebase', ...extra, upstream]).code;
}

export function rebaseInteractive(ctx: GitContext, upstream?: string): Promise<number> {
  const args = ['rebase', '-i'];
  if (upstream) args.push(upstream);
  return ctx.interactive('git', args);
}

export function rebaseContinue(ctx: GitContext, reuseMessage = false): Promise<number> {
  // C-u: GIT_EDITOR=true trick reuses the old message without editing [lisp]
  return ctx.interactive('git', ['rebase', '--continue'],
    reuseMessage ? { env: { GIT_EDITOR: 'true' } } : undefined);
}

/** Edit a single older commit: interactive rebase with the commit marked
 * `edit` (sequence editor pins the todo via sed). */
export async function rebaseEditSingle(ctx: GitContext, c: string): Promise<number> {
  const short = ctx.run(['rev-parse', '--short', c]).stdout.trim();
  const sed = `sed -i -e 's/^pick \\(${short}\\)/edit \\1/'`;
  return ctx.interactive('git', ['-c', `sequence.editor=${sed}`, 'rebase', '-i', `${c}^`]);
}

/** Reword a single older commit (message editor pops during the rebase). */
export async function rebaseRewordSingle(ctx: GitContext, c: string): Promise<number> {
  const short = ctx.run(['rev-parse', '--short', c]).stdout.trim();
  const sed = `sed -i -e 's/^pick \\(${short}\\)/reword \\1/'`;
  return ctx.interactive('git', ['-c', `sequence.editor=${sed}`, 'rebase', '-i', `${c}^`]);
}

/** Remove a single older commit by dropping its todo line. */
export async function rebaseRemoveSingle(ctx: GitContext, c: string): Promise<number> {
  const short = ctx.run(['rev-parse', '--short', c]).stdout.trim();
  const sed = `sed -i -e '/${short}/d'`;
  return ctx.interactive('git', ['-c', `sequence.editor=${sed}`, 'rebase', '-i', `${c}^`]);
}

export function rebaseSkip(ctx: GitContext): number {
  return ctx.run(['rebase', '--skip']).code;
}

export function rebaseAbort(ctx: GitContext): number {
  return ctx.run(['rebase', '--abort']).code;
}

export function rebaseAutosquash(ctx: GitContext, upstream: string): number {
  return ctx.run(['rebase', '-i', '--autosquash', '--autostash', upstream], '').code;
}

/** Rebase subset: apply commits in range onto current HEAD. */
export function rebaseSubset(ctx: GitContext, base: string, onto: string): number {
  return ctx.run(['rebase', '--onto', onto, base]).code;
}

// ---- cherry-pick / revert (magit-sequence.el) ----
export function cherryPick(ctx: GitContext, hashes: string[], noCommit = false): number {
  return ctx.run(['cherry-pick', ...(noCommit ? ['--no-commit'] : []), ...hashes]).code;
}

export function cherryApplyChanges(ctx: GitContext, hashes: string[]): number {
  return ctx.run(['cherry-pick', '--no-commit', ...hashes]).code;
}

export function revertCommits(ctx: GitContext, hashes: string[], noCommit = false): number {
  return ctx.run(['revert', ...(noCommit ? ['--no-commit'] : []), ...hashes]).code;
}

/** The active sequencer: REVERT_HEAD means a revert is running [BUGFIX:
 * skip used to always issue `cherry-pick --skip` even mid-revert]. */
export function activeSequencer(ctx: GitContext): 'revert' | 'cherry-pick' {
  if (fs.existsSync(path.join(ctx.repoRoot, '.git', 'REVERT_HEAD'))) return 'revert';
  return 'cherry-pick';
}

export function sequencerContinue(ctx: GitContext): Promise<number> {
  const kind = activeSequencer(ctx);
  return ctx.interactive('git', [kind === 'revert' ? 'revert' : 'cherry-pick', '--continue']);
}

export function sequencerSkip(ctx: GitContext, kind?: 'cherry-pick' | 'revert'): number {
  const k = kind ?? activeSequencer(ctx);
  return ctx.run([k === 'revert' ? 'revert' : 'cherry-pick', '--skip']).code;
}

export function sequencerAbort(ctx: GitContext, kind?: 'cherry-pick' | 'revert'): number {
  const k = kind ?? activeSequencer(ctx);
  if (k === 'revert') {
    const r = ctx.run(['revert', '--abort']);
    if (r.code === 0) return 0;
    return ctx.run(['cherry-pick', '--abort']).code;
  }
  const r = ctx.run(['cherry-pick', '--abort']);
  if (r.code === 0) return 0;
  return ctx.run(['revert', '--abort']).code;
}

// ---- cherry move commands (magit-cherry harvest/donate/spinout/spinoff) ----

function upstreamTip(ctx: GitContext): string | undefined {
  return ctx.revParse('@{upstream}');
}

/**
 * Donate: move current branch's commits to OTHER (its tip becomes HEAD),
 * then rewind the current branch to where OTHER was.
 */
export function cherryDonate(ctx: GitContext, other: string): number {
  const oldOther = ctx.revParse(other);
  if (!oldOther) return 1;
  if (ctx.run(['branch', '-f', other, 'HEAD']).code !== 0) return 1;
  return ctx.run(['reset', '--hard', oldOther]).code;
}

/**
 * Harvest: bring OTHER's commits into the current branch (cherry-pick the
 * range since the merge base); rewind OTHER to that base. Conflicts leave
 * a sequence in progress for manual finishing.
 */
export function cherryHarvest(ctx: GitContext, other: string): number {
  const base = ctx.revParse(other) ? ctx.run(['merge-base', 'HEAD', other]).stdout.trim() : '';
  if (!base) return 1;
  if (ctx.run(['cherry-pick', `${base}..${other}`]).code !== 0) return 1;
  return ctx.run(['branch', '-f', other, base]).code;
}

/**
 * Spinout: move current's commits to NEW branch; rewind current to its
 * upstream tip and stay put.
 */
export function cherrySpinout(ctx: GitContext, name: string): number {
  const up = upstreamTip(ctx);
  if (!up) return 1;
  if (ctx.run(['branch', name, 'HEAD']).code !== 0) return 1;
  return ctx.run(['reset', '--hard', up]).code;
}

/**
 * Spinoff: like spinout but checks the new branch out; the abandoned
 * branch is rewound to the upstream tip via branch -f (no worktree move).
 */
export function cherrySpinoff(ctx: GitContext, name: string): number {
  const up = upstreamTip(ctx);
  if (!up) return 1;
  const prev = ctx.run(['branch', '--show-current']).stdout.trim();
  if (ctx.run(['checkout', '-b', name]).code !== 0) return 1;
  if (prev && prev !== name) return ctx.run(['branch', '-f', prev, up]).code;
  return 0;
}

// ---- reset (magit-reset.el) ----
export function resetTo(ctx: GitContext, ref: string, mode: 'soft' | 'mixed' | 'hard' | 'keep'): number {
  return ctx.run(['reset', `--${mode}`, ref]).code;
}

export function resetIndex(ctx: GitContext, ref: string): number {
  // reset index entries to ref without touching worktree
  return ctx.run(['reset', ref]).code;
}

/** Worktree-only reset ([lisp] magit-reset-worktree): checkout-index
 * --force out of a TEMP index seeded from COMMIT; HEAD and index stay.
 * Files tracked now but absent from COMMIT are removed from the disk. */
export function resetWorktree(ctx: GitContext, ref: string): number {
  const tmp = path.join(ctx.repoRoot, '.git', 'tsmagit-reset-worktree-index');
  try { fs.rmSync(tmp, { force: true }); } catch { /* fresh */ }
  if (ctx.run(['read-tree', ref], undefined, { env: { GIT_INDEX_FILE: tmp } }).code !== 0) return 1;
  const r = ctx.run(['checkout-index', '--all', '--force'], undefined, { env: { GIT_INDEX_FILE: tmp } });
  // drop files present in the current index but not in the target tree
  const target = new Set(ctx.run(['ls-tree', '-r', '--name-only', ref]).stdout.split('\n'));
  for (const f of ctx.run(['ls-files']).stdout.split('\n').map(s => s.trim())) {
    if (f && !target.has(f)) {
      try { fs.rmSync(path.join(ctx.repoRoot, f), { force: true }); } catch { /* best effort */ }
    }
  }
  try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
  return r.code;
}

export function checkoutFile(ctx: GitContext, file: string, from = 'HEAD'): number {
  return ctx.run(['checkout', from, '--', file]).code;
}

// ---- bisect (magit-bisect.el) ----
export function bisectStart(ctx: GitContext, bad?: string, good?: string): number {
  return ctx.run(['bisect', 'start', ...(bad ? [bad] : []), ...(good ? [good] : [])]).code;
}

export function bisectMark(ctx: GitContext, mark: 'good' | 'bad' | 'skip'): number {
  return ctx.run(['bisect', mark]).code;
}

export function bisectReset(ctx: GitContext): number {
  return ctx.run(['bisect', 'reset']).code;
}

export function bisectLog(ctx: GitContext): string {
  return ctx.run(['bisect', 'log']).stdout;
}

// ---- notes (magit-notes.el) ----
export function noteEdit(ctx: GitContext, obj: string, message?: string): number {
  return message
    ? ctx.run(['notes', 'add', '-m', message, obj]).code
    : ctx.run(['notes', 'add', '-f', obj]).code;
}

export function noteRemove(ctx: GitContext, obj: string): number {
  return ctx.run(['notes', 'remove', obj]).code;
}

export function notesPrune(ctx: GitContext): number {
  return ctx.run(['notes', 'prune']).code;
}
