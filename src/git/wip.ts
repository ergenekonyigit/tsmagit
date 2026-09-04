// Wip-mode machinery (magit-wip.el port). Snapshots are commits on
// refs/wip/{index,wtree}/<branchref> (literal HEAD when detached); untracked
// files are never included and nothing happens before the first commit.
// Trigger policy per [MAP:wip]: BEFORE destructive ops (discard/reverse/
// reset-hard/unstage-all family), AFTER apply/stage-family ops, explicitly
// via `z r`; save-based triggers dropped (no resident editor).
import * as fs from 'fs';
import * as path from 'path';
import { GitContext } from '../commands/context';

/** Enumerated trigger sites wired in the TUI (issue 16 addendum #4):
 * pre-destructive = discard/reverse/reset-hard/unstage-all family,
 * post = apply/stage family, plus the explicit `z r`. */
export const PRE_DESTRUCTIVE_TASKS = [
  'discard-lines', 'discard-hunks', 'discard-file', 'keep-unmerged-side',
  'reverse', 'reset-hard', 'reset-keep', 'unstage-all',
] as const;
export const POST_APPLY_TASKS = [
  'apply', 'stage', 'stage-all', 'cherry-apply',
] as const;
export type WipTask = (typeof PRE_DESTRUCTIVE_TASKS)[number] | (typeof POST_APPLY_TASKS)[number] | 'explicit';

/** Mode state mirrors the global minor mode; persisted in config. */
export function enabledP(ctx: GitContext): boolean {
  const v = ctx.config('tsmagit.wip-mode');
  return v === 't' || v === 'true' || v === '1';
}

export function setEnabled(ctx: GitContext, on: boolean): void {
  if (on) ctx.setConfig('tsmagit.wip-mode', 't');
  else ctx.run(['config', '--unset', 'tsmagit.wip-mode']);
}

function namespace(ctx: GitContext): string {
  // must end with "/" [lisp]
  let ns = ctx.config('tsmagit.wip-namespace') ?? 'refs/wip/';
  if (!ns.endsWith('/')) ns += '/';
  return ns;
}

/** Full branch ref of HEAD, literal "HEAD" when detached; undefined before
 * the first commit (magit-wip-get-ref port). */
export function headRef(ctx: GitContext): string | undefined {
  const r = ctx.run(['symbolic-ref', '-q', 'HEAD']);
  const ref = r.code === 0 ? r.stdout.trim() : 'HEAD';
  return ctx.revParse(ref) ? ref : undefined;
}

export function indexRef(ctx: GitContext, branchref?: string): string {
  const ref = branchref ?? headRef(ctx);
  return `${namespace(ctx)}index/${(ref && ref.startsWith('refs/')) ? ref : 'HEAD'}`;
}

export function wtreeRef(ctx: GitContext, branchref?: string): string {
  const ref = branchref ?? headRef(ctx);
  return `${namespace(ctx)}wtree/${(ref && ref.startsWith('refs/')) ? ref : 'HEAD'}`;
}

/** Wip parent: the existing wip tip while it still sits on the branch's
 * fork point, otherwise the branch itself (magit-wip-get-parent). */
function getParent(ctx: GitContext, ref: string, wipref: string): string {
  const wip = ctx.revParse(wipref);
  if (wip) {
    const mb = ctx.run(['merge-base', wipref, ref]).stdout.trim();
    if (mb && mb === ctx.revParse(ref)) return wipref;
  }
  return ref;
}

function updateRef(ctx: GitContext, ref: string, message: string, rev: string): void {
  const r = ctx.run(['update-ref', '--create-reflog', '-m', message, ref, rev]);
  if (r.code !== 0) throw new Error(`Cannot update ${ref} with ${rev}`);
}

function lastMergeSecondParent(ctx: GitContext, wipref: string): string | undefined {
  const r = ctx.run(['log', '--format=%H', '-1', '--merges', wipref]);
  const merge = r.stdout.trim().split('\n')[0];
  if (!merge) return undefined;
  const p = ctx.run(['rev-parse', `${merge}^2`]);
  return p.code === 0 ? p.stdout.trim() : undefined;
}

/**
 * Core update step (magit-wip-update-wipref port): restart-marker commit,
 * optional branch merge (tsmagit.wip-merge-branch), then the snapshot
 * commit when the tree actually differs.
 */
function updateWipref(
  ctx: GitContext,
  ref: string,
  wipref: string,
  tree: string,
  parentIn: string,
  files: string[],
  msg: string | undefined,
  kind: string,
): void {
  const mergeBranch = ctx.config('tsmagit.wip-merge-branch') === 't';
  let parent = parentIn;
  if (parent !== wipref && (!mergeBranch || !ctx.revParse(wipref))) {
    const startMsg = `start autosaving ${kind}`;
    const c = ctx.run(['commit-tree', '--no-gpg-sign', '-p', parent, '-m', startMsg, `${parent}^{tree}`]);
    if (c.code !== 0) throw new Error(c.stderr.split('\n')[0] || 'commit-tree failed');
    updateRef(ctx, wipref, startMsg, c.stdout.trim());
    parent = wipref;
  } else if (mergeBranch
    && (ctx.run(['merge-base', '--is-ancestor', ref, wipref]).code !== 0
      || !(() => {
        const sp = lastMergeSecondParent(ctx, wipref);
        return sp ? ctx.run(['merge-base', '--is-ancestor', sp, ref]).code === 0 : false;
      })())) {
    const startMsg = `merge ${ref} into ${kind}`;
    const c = ctx.run(['commit-tree', '--no-gpg-sign', '-p', wipref, '-p', ref, '-m', startMsg, `${ref}^{tree}`]);
    if (c.code !== 0) throw new Error(c.stderr.split('\n')[0] || 'commit-tree failed');
    updateRef(ctx, wipref, startMsg, c.stdout.trim());
    parent = wipref;
  }
  // only commit when the tree differs from the parent's ([lisp] diff-tree)
  const args = ['diff-tree', '--quiet', parent, tree];
  if (files.length > 0) args.push('--', ...files);
  if (ctx.run(args).code === 0) return;
  let message = msg;
  if (!message || message.startsWith(' ')) {
    const n = files.length;
    const prefix = n === 0 ? 'autosave tracked files'
      : n > 1 ? `autosave ${n} files`
        : `autosave ${files[0]}`;
    message = msg ? `${prefix}${msg}` : prefix;
  }
  const c = ctx.run(['commit-tree', '--no-gpg-sign', '-p', parent, '-m', message!, tree]);
  if (c.code !== 0) throw new Error(c.stderr.split('\n')[0] || 'commit-tree failed');
  updateRef(ctx, wipref, message!, c.stdout.trim());
}

function tempIndexPath(ctx: GitContext): string {
  const r = ctx.run(['rev-parse', '--git-path', 'tsmagit-wip-index']);
  return r.code === 0
    ? path.resolve(ctx.repoRoot, r.stdout.trim())
    : path.join(ctx.repoRoot, '.git', 'tsmagit-wip-index');
}

/** Index tree (plain write-tree). */
function indexTree(ctx: GitContext): string | undefined {
  const r = ctx.run(['write-tree']);
  return r.code === 0 ? r.stdout.trim() : undefined;
}

/**
 * Worktree tree over tracked modifications only, seeded from PARENT so
 * deletions register (`add -u .`) — never untracked ([MAP:wip]).
 */
function worktreeTree(ctx: GitContext, parent: string, files: string[]): string | undefined {
  const tmp = tempIndexPath(ctx);
  try { fs.rmSync(tmp, { force: true }); } catch { /* fresh */ }
  try {
    const env = { GIT_INDEX_FILE: tmp };
    if (ctx.run(['read-tree', parent], undefined, { env }).code !== 0) return undefined;
    if (files.length > 0) {
      // Restrict explicit paths to files present in PARENT.  `--add` would
      // turn an untracked path supplied by a caller into a WIP commit entry.
      const listed = ctx.run(['ls-tree', '-r', '--name-only', parent, '--', ...files]);
      if (listed.code !== 0) return undefined;
      const tracked = listed.stdout.split('\n').map(s => s.trim()).filter(Boolean);
      if (tracked.length === 0) return undefined;
      if (ctx.run(['update-index', '--remove', '--ignore-skip-worktree-entries', '--', ...tracked],
        undefined, { env }).code !== 0) return undefined;
    } else if (ctx.run(['add', '-u', '.'], undefined, { env }).code !== 0) return undefined;
    const wt = ctx.run(['write-tree'], undefined, { env });
    return wt.code === 0 ? wt.stdout.trim() : undefined;
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
  }
}

/**
 * Commit tracked-file changes to both wip refs (magit-wip-commit port).
 * No-op when HEAD has no commit yet or FILES exclude everything.
 */
export function wipCommit(ctx: GitContext, opts: { files?: string[]; msg?: string } = {}): void {
  const ref = headRef(ctx);
  if (!ref) return;
  const files = (opts.files ?? []).filter(f => !f.endsWith('/'));
  const iParent = getParent(ctx, ref, indexRef(ctx));
  const iTree = indexTree(ctx);
  if (!iTree) return;
  updateWipref(ctx, ref, indexRef(ctx), iTree, iParent, [], opts.msg, 'index');
  const wParent = getParent(ctx, ref, wtreeRef(ctx));
  const wTree = worktreeTree(ctx, wParent, files);
  if (!wTree) return; // "Index locked; no worktree wip commit created"
  updateWipref(ctx, ref, wtreeRef(ctx), wTree, wParent, files, opts.msg, 'worktree');
}

/** Explicit `z r` entry point (always allowed, mode or not [lisp]). */
export function wipCommitExplicit(ctx: GitContext, msg?: string): void {
  wipCommit(ctx, { msg: msg ?? 'wip-save tracked files' });
}
