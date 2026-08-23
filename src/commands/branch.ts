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

export function spinoff(ctx: GitContext, name: string): number {
  return ctx.run(['checkout', '-b', name]).code; // carries uncommitted changes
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
