// Branch, remote, tag, stash, worktree, merge/rebase/sequence operations.
import { GitContext } from './context';

// ---- branch (magit-branch.el) ----
export function checkout(ctx: GitContext, ref: string): number {
  return ctx.run(['checkout', ref]).code;
}

export function branchCreate(ctx: GitContext, name: string, start = 'HEAD', checkoutNew = false): number {
  const r = ctx.run([checkoutNew ? 'checkout' : 'branch', ...(checkoutNew ? ['-b'] : []), name, start]);
  return r.code;
}

export function branchDelete(ctx: GitContext, name: string, force = false): number {
  const r = ctx.run(['branch', force ? '-D' : '-d', name]);
  if (r.code === 0) return 0;
  // maybe it's a remote branch
  return ctx.run(['push', 'origin', '--delete', name]).code;
}

export function branchRename(ctx: GitContext, oldName: string, newName: string): number {
  return ctx.run(['branch', '-m', oldName, newName]).code;
}

export function branchReset(ctx: GitContext, name: string, to: string): number {
  return ctx.run(['branch', '-f', name, to]).code;
}

export function setUpstream(ctx: GitContext, branch: string, upstream: string | undefined): number {
  if (!upstream) return ctx.run(['branch', '--unset-upstream', branch]).code;
  return ctx.run(['branch', '--set-upstream-to', upstream, branch]).code;
}

/** Shared spinoff machinery ([lisp] magit--branch-spinoff): create BRANCH at
 * HEAD, track the current branch's upstream, then rewind the current branch
 * to its fork point so unpushed commits MOVE to the new branch. */
function spinoffRewind(ctx: GitContext, name: string, checkoutNew: boolean): number {
  if (ctx.revParse(name)) return 1; // cannot spin off an existing branch
  const current = ctx.run(['branch', '--show-current']).stdout.trim();
  const r = checkoutNew
    ? ctx.run(['checkout', '-b', name, ...(current ? [current] : [])])
    : ctx.run(['branch', name, ...(current ? [current] : [])]);
  if (r.code !== 0) return r.code;
  if (!current) return 0;
  const tracked = ctx.run(['rev-parse', '--abbrev-ref', `${current}@{upstream}`]).stdout.trim();
  const valid = tracked && !tracked.includes('@{');
  if (valid) ctx.run(['branch', '--set-upstream-to', tracked, name]);
  // no upstream / no unpushed commits -> new branch only, old one untouched
  if (!valid) return 0;
  const base = ctx.run(['merge-base', current, tracked]).stdout.trim();
  const curTip = ctx.revParse(current);
  if (!base || base === curTip) return 0;
  return ctx.run(['update-ref', '-m', `reset: moving to ${base}`, `refs/heads/${current}`, base]).code;
}

export function spinoff(ctx: GitContext, name: string): number {
  return spinoffRewind(ctx, name, true);
}

/**
 * Spinout ([lisp] magit-branch-spinout): like spinoff but stays on the
 * current branch — a new branch is created at HEAD carrying the unpushed
 * commits. Behaves as spinoff when there are uncommitted changes.
 */
export function spinout(ctx: GitContext, name: string): number {
  const dirty = ctx.run(['status', '--porcelain']).stdout.trim() !== '';
  if (dirty) return spinoff(ctx, name);
  return spinoffRewind(ctx, name, false);
}

/**
 * Orphan branch ([lisp] magit-branch-orphan): create and checkout an
 * orphan BRANCH with contents from revision START.
 */
export function branchOrphan(ctx: GitContext, name: string, start = 'HEAD'): number {
  return ctx.run(['checkout', '--orphan', name, start]).code;
}

/**
 * Hybrid dwim checkout-or-create ([lisp] magit-branch-or-checkout):
 * resolvable input checks out like `b b`; otherwise creates + checks out
 * a new branch of that name from START.
 */
export function branchOrCheckout(ctx: GitContext, arg: string, start?: string): number {
  const cleaned = arg.replace(/^heads\//, '');
  if (start === undefined && ctx.revParse(cleaned)) return checkout(ctx, cleaned);
  if (!start) return 1;
  return ctx.run(['checkout', '-b', cleaned, start]).code;
}

/**
 * Checkout remote ref ([lisp] magit-checkout-remote-ref): fetch REF from
 * REMOTE and check out FETCH_HEAD.
 */
export function checkoutRemoteRef(ctx: GitContext, remote: string, ref: string): number {
  if (ctx.run(['fetch', remote, ref]).code !== 0) return 1;
  return ctx.run(['checkout', 'FETCH_HEAD']).code;
}

/** Shelve a branch: refs/heads/B moves to refs/shelved/YYYY-MM-DD-B. */
export function branchShelve(ctx: GitContext, name: string): number {
  const cs = ctx.run(['show', '-s', '--format=%cs', name]);
  if (cs.code !== 0) return cs.code;
  const shelved = `refs/shelved/${cs.stdout.trim()}-${name}`;
  const old = `refs/heads/${name}`;
  if (ctx.run(['update-ref', shelved, old, '']).code !== 0) return 1;
  return ctx.run(['branch', '-D', name]).code;
}

/** Unshelve: refs/shelved/B (date prefix stripped) returns to heads/. */
export function branchUnshelve(ctx: GitContext, name: string): number {
  const stripped = /^\d{4}-\d{2}-\d{2}-(.*)$/.exec(name)?.[1] ?? name;
  const old = `refs/shelved/${name}`;
  if (ctx.run(['update-ref', `refs/heads/${stripped}`, old, '']).code !== 0) return 1;
  ctx.run(['update-ref', '-d', old]);
  return 0;
}

/** Local branches not merged into their upstream (delete-confirm input). */
export function unmergedBranches(ctx: GitContext): string[] {
  const r = ctx.run(['for-each-ref', '--format=%(refname:short)', '--no-merged', 'refs/heads']);
  return r.stdout.split('\n').map(s => s.trim()).filter(Boolean);
}

// ---- remote (magit-remote.el) ----
export function remoteAdd(ctx: GitContext, name: string, url: string): number {
  return ctx.run(['remote', 'add', name, url]).code;
}

export function remoteRemove(ctx: GitContext, name: string): number {
  return ctx.run(['remote', 'remove', name]).code;
}

export function remoteRename(ctx: GitContext, oldName: string, newName: string): number {
  return ctx.run(['remote', 'rename', oldName, newName]).code;
}

export function remoteSetUrl(ctx: GitContext, name: string, url: string, push = false): number {
  return ctx.run(['remote', 'set-url', ...(push ? ['--push'] : []), name, url]).code;
}

export function remotePrune(ctx: GitContext, name: string): number {
  return ctx.run(['remote', 'prune', name]).code;
}

// ---- network (magit-fetch/pull/push.el) ----
export function fetchAll(ctx: GitContext, prune = false): number {
  return ctx.run(prune ? ['fetch', '--all', '--prune'] : ['fetch', '--all']).code;
}

export function fetchRemote(ctx: GitContext, remote: string): number {
  return ctx.run(['fetch', remote]).code;
}

export function pullUpstream(ctx: GitContext): { code: number; stderr: string } {
  const r = ctx.run(['pull']);
  return { code: r.code, stderr: r.stderr };
}

export function pullFrom(ctx: GitContext, remote: string, branch?: string): number {
  return ctx.run(branch ? ['pull', remote, branch] : ['pull', remote]).code;
}

export function pushUpstream(ctx: GitContext, extra: string[] = []): number {
  return ctx.run(['push', ...extra]).code;
}

export function pushTo(ctx: GitContext, remote: string, branch?: string, extra: string[] = []): number {
  return ctx.run(['push', ...extra, remote, ...(branch ? [branch] : [])]).code;
}

export function pushTags(ctx: GitContext): number {
  return ctx.run(['push', '--tags']).code;
}

export function pushTag(ctx: GitContext, tag: string, remote = 'origin'): number {
  return ctx.run(['push', remote, `refs/tags/${tag}`]).code;
}

// ---- tag (magit-tag.el) ----
export function tagCreate(ctx: GitContext, name: string, at = 'HEAD', message?: string): number {
  return message
    ? ctx.run(['tag', '-a', name, '-m', message, at]).code
    : ctx.run(['tag', name, at]).code;
}

export function tagDelete(ctx: GitContext, names: string[]): number {
  return ctx.run(['tag', '-d', ...names]).code;
}

export function tagPrune(ctx: GitContext, remote = 'origin'): number {
  // delete local tags missing on remote
  const remoteTags = ctx.run(['ls-remote', '--tags', remote]);
  if (remoteTags.code !== 0) return remoteTags.code;
  const remoteNames = new Set(
    remoteTags.stdout.split('\n').filter(Boolean)
      .map(l => l.split('\t')[1]!.replace(/^refs\/tags\//, '').replace(/\^\{\}$/, '')),
  );
  const local = ctx.run(['tag', '-l']);
  const gone = local.stdout.split('\n').filter(t => t && !remoteNames.has(t));
  if (gone.length === 0) return 0;
  return tagDelete(ctx, gone);
}

// ---- stash (magit-stash.el) ----
export function stashPush(ctx: GitContext, message?: string, extra: string[] = []): number {
  return ctx.run(['stash', 'push', ...(message ? ['-m', message] : []), ...extra]).code;
}

export function snapshot(ctx: GitContext, message?: string): number {
  return ctx.run(['stash', 'store', ...([] as string[]), '-m', message ?? 'snapshot']).code === 0
    ? 0 : ctx.run(['stash']).code;
}

export function stashPop(ctx: GitContext, index = 0): number {
  return ctx.run(['stash', 'pop', `stash@{${index}}`]).code;
}

export function stashApply(ctx: GitContext, index = 0): number {
  return ctx.run(['stash', 'apply', `stash@{${index}}`]).code;
}

export function stashDrop(ctx: GitContext, index = 0): number {
  return ctx.run(['stash', 'drop', `stash@{${index}}`]).code;
}

export function stashBranch(ctx: GitContext, branch: string, index = 0): number {
  return ctx.run(['stash', 'branch', branch, `stash@{${index}}`]).code;
}
