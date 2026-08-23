// Sequence operations: merge, rebase, cherry-pick, revert, reset.
import { GitContext } from './context';

// ---- merge (magit-merge.el) ----
export function mergePlain(ctx: GitContext, ref: string, extra: string[] = []): number {
  return ctx.run(['merge', ...extra, ref]).code;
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

export function rebaseContinue(ctx: GitContext): Promise<number> {
  return ctx.interactive('git', ['rebase', '--continue']);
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

export function sequencerContinue(ctx: GitContext): Promise<number> {
  return ctx.interactive('git', ['cherry-pick', '--continue']);
}

export function sequencerSkip(ctx: GitContext): number {
  return ctx.run(['cherry-pick', '--skip']).code;
}

export function sequencerAbort(ctx: GitContext): number {
  const r = ctx.run(['cherry-pick', '--abort']);
  if (r.code === 0) return 0;
  return ctx.run(['revert', '--abort']).code;
}

// ---- reset (magit-reset.el) ----
export function resetTo(ctx: GitContext, ref: string, mode: 'soft' | 'mixed' | 'hard' | 'keep'): number {
  return ctx.run(['reset', `--${mode}`, ref]).code;
}

export function resetIndex(ctx: GitContext, ref: string): number {
  // reset index entries to ref without touching worktree
  return ctx.run(['reset', ref]).code;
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
