// Remote/network machinery: refspec calculations, push-remote resolution and
// remote config operations (port of magit-remote.el + the refspec helpers of
// magit-git.el). Mechanism only — orchestration/prompts live in the command
// layer ([MAP:process] streaming runs are issued by callers).
import type { GitContext } from '../commands/context';

export function listRemotes(ctx: GitContext): string[] {
  return ctx.run(['remote']).stdout.split('\n').map(s => s.trim()).filter(Boolean);
}

/** `git config --get-all KEY` (multi-value read). */
export function getConfigAll(ctx: GitContext, key: string): string[] {
  const r = ctx.run(['config', '--get-all', key]);
  return r.code === 0 ? r.stdout.split('\n').map(s => s.trim()).filter(Boolean) : [];
}

/** magit-set-all port: replace every value of a multi-value variable. */
export function setConfigAll(ctx: GitContext, values: string[], key: string): void {
  ctx.run(['config', '--unset-all', key]);
  for (const v of values) ctx.run(['config', '--add', key, v]);
}

/**
 * magit--push-remote-variable port: which config variable governs the
 * push-remote. Without a branch (or with preferDefault) that is the global
 * `remote.pushDefault`, else the per-branch `branch.<B>.pushRemote`.
 */
export function pushRemoteVariable(branch: string | undefined, preferDefault = false, short = false): string {
  if (!branch || preferDefault) return short ? 'pushDefault' : 'remote.pushDefault';
  return short ? 'pushRemote' : `branch.${branch}.pushRemote`;
}

/** magit-get-push-remote port: branch.B.pushRemote, else remote.pushDefault. */
export function getPushRemote(ctx: GitContext, branch?: string): string | undefined {
  if (branch) {
    const perBranch = ctx.config(`branch.${branch}.pushRemote`);
    if (perBranch !== undefined && perBranch !== '') return perBranch;
  }
  return ctx.config('remote.pushDefault') || undefined;
}

/** magit-get-push-branch port: `<pushRemote>/<branch>`, verified on demand. */
export function getPushBranch(ctx: GitContext, branch?: string, verify = false): string | undefined {
  const b = branch;
  if (!b) return undefined;
  const remote = getPushRemote(ctx, b);
  if (!remote) return undefined;
  const target = `${remote}/${b}`;
  if (verify && !ctx.revParse(target)) return undefined;
  return target;
}

/** branch.B.remote when it is a named remote ("." means local). */
export function upstreamRemoteName(ctx: GitContext, branch?: string): string | undefined {
  if (!branch) return undefined;
  const remote = ctx.config(`branch.${branch}.remote`);
  return remote && remote !== '.' ? remote : undefined;
}

/** magit--unnamed-upstream-p port: url-style remote + refs/-prefixed merge. */
export function unnamedUpstreamP(remote?: string, merge?: string): boolean {
  // lisp regexp "\`\.\{0,2\}/|[:@]": leading "/", "./" or "../", else :/@
  return !!remote && /(^\.?\.?\/|[:@])/.test(remote) && !!merge && merge.startsWith('refs/');
}

/** magit--valid-upstream-p port: named-or-local remote + refs/ merge spec. */
export function validUpstreamP(ctx: GitContext, remote?: string, merge?: string): boolean {
  if (!merge || !merge.startsWith('refs/')) return false;
  return remote === '.' || listRemotes(ctx).includes(remote ?? '');
}

/** magit-get-upstream-branch port: existing upstream branch or nil. */
export function getUpstreamBranch(ctx: GitContext, branch?: string): string | undefined {
  if (!branch) return undefined;
  const full = ctx.run(['rev-parse', '--symbolic-full-name', `${branch}@{upstream}`]);
  if (full.code !== 0) return undefined;
  const name = full.stdout.trim();
  return name.replace(/^refs\/(heads|remotes)\//, '');
}

function primaryRemote(ctx: GitContext): string | undefined {
  const remotes = listRemotes(ctx);
  const preferred: string[] = [];
  const configured = ctx.config('magit.primaryRemote');
  if (configured) preferred.push(configured);
  // [lisp] magit-primary-remote-names
  preferred.push('upstream', 'origin');
  return preferred.find(r => remotes.includes(r));
}

/**
 * magit-get-current-remote port: the upstream's remote when named (or an
 * unnamed url when allowUnnamed), else the single configured remote, else
 * the primary remote.
 */
export function getCurrentRemote(ctx: GitContext, opts: { allowUnnamed?: boolean } = {}): string | undefined {
  const branch = ctx.run(['symbolic-ref', '--short', 'HEAD']).code === 0
    ? ctx.run(['symbolic-ref', '--short', 'HEAD']).stdout.trim()
    : undefined;
  const remote = upstreamRemoteName(ctx, branch);
  if (remote) {
    if (listRemotes(ctx).includes(remote)) return remote;
    // unnamed urls count only when allowed; heuristic mirrors lisp: path-ish,
    // host: or @ forms (but not ".")
    if (opts.allowUnnamed && /(^.{0,2}\/|[:@])/.test(remote)) return remote;
  }
  const remotes = listRemotes(ctx);
  if (remotes.length === 1) return remotes[0];
  return primaryRemote(ctx);
}

/**
 * magit-remote--cleanup-push-variables port: fix remote.pushDefault and
 * remove/rewrite branch.*.pushRemote entries pointing at the old remote.
 */
export function cleanupPushVariables(ctx: GitContext, oldRemote: string, newRemote?: string): void {
  if (ctx.config('remote.pushDefault') === oldRemote) {
    if (newRemote) ctx.setConfig('remote.pushDefault', newRemote);
    else ctx.run(['config', '--unset', 'remote.pushDefault']);
  }
  const r = ctx.run(['config', '--name-only', '--get-regexp', '^branch\\.[^.]*\\.pushRemote', `^${oldRemote}$`]);
  for (const line of r.stdout.split('\n').map(s => s.trim()).filter(Boolean)) {
    if (newRemote) ctx.setConfig(line, newRemote);
    else ctx.run(['config', '--unset', line]);
  }
}

const REFSPEC_RE = /^\+?([^:]+):(.*)$/;

export function parseRefspec(refspec: string): { theirs: string; ours: string } | undefined {
  const m = REFSPEC_RE.exec(refspec);
  return m ? { theirs: m[1]!, ours: m[2]! } : undefined;
}

/** The standard wildcard refspec for a remote. */
export function defaultRefspec(remote: string): string {
  return `+refs/heads/*:refs/remotes/${remote}/*`;
}

export interface StaleRefspec {
  refspec: string;
  /** Remote-tracking branches created by this refspec (to delete). */
  refs: string[];
}

function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${glob.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*')}$`);
}

function listRemoteBranches(ctx: GitContext, remote: string): string[] {
  // full refnames ([lisp] magit-list-remote-branches), HEAD excluded
  const r = ctx.run(['for-each-ref', '--format=%(refname)', `refs/remotes/${remote}`]);
  return r.stdout.split('\n').map(s => s.trim())
    .filter(Boolean)
    .filter(ref => !ref.endsWith('/HEAD'));
}

/** Refs still advertised by the remote itself, as full refnames [lisp]. */
function remoteListRefs(ctx: GitContext, remote: string): string[] {
  // magit-remote-list-refs: every advertised ref (tags included) minus
  // peeled "^{}" lines; the name resolves via git (insteadOf-safe)
  const r = ctx.run(['ls-remote', remote]);
  return r.stdout.split('\n').filter(Boolean)
    .filter(l => !l.endsWith('^{}'))
    .map(l => l.split('\t')[1] ?? '')
    .filter(Boolean);
}

/**
 * magit-remote-prune-refspecs computation: a refspec is stale when no branch
 * left on the remote would be fetched due to it; its tracking branches go too.
 */
export function staleRefspecs(ctx: GitContext, remote: string): StaleRefspec[] {
  const trackingRefs = listRemoteBranches(ctx, remote);
  const remoteRefs = remoteListRefs(ctx, remote);
  const variable = `remote.${remote}.fetch`;
  const refspecs = getConfigAll(ctx, variable);
  const stale: StaleRefspec[] = [];
  for (const refspec of refspecs) {
    const parsed = parseRefspec(refspec);
    if (!parsed) continue;
    let fetchesSomething: boolean;
    if (parsed.theirs.includes('*')) {
      const re = globToRegExp(parsed.theirs);
      fetchesSomething = remoteRefs.some(b => re.test(b));
    } else {
      fetchesSomething = remoteRefs.includes(parsed.theirs);
    }
    if (fetchesSomething) continue;
    let refs: string[];
    if (parsed.ours.includes('*')) {
      const re = globToRegExp(parsed.ours);
      refs = trackingRefs.filter(b => re.test(b));
    } else {
      refs = trackingRefs.filter(b => b === parsed.ours);
    }
    stale.push({ refspec, refs });
  }
  return stale;
}

/** magit--log-action wording for one deleted tracking branch. */
export function deleteBranchLogLine(ref: string, wasShort: string): string {
  return `Deleting branch ${ref} (was ${wasShort})`;
}

/** Short hash a tracking ref points at ('' when unresolvable). */
export function shortRevOf(ctx: GitContext, ref: string): string {
  const r = ctx.run(['rev-parse', '--short', ref]);
  return r.code === 0 ? r.stdout.trim() : '';
}

/**
 * magit--get-default-branch port: [primaryRemote, defaultBranchName].
 * With update, refreshes the remote HEAD first (fetch --prune + set-head).
 */
export function getDefaultBranch(ctx: GitContext, update = false): { remote: string; branch?: string } | undefined {
  const remote = primaryRemote(ctx);
  if (!remote) return undefined;
  if (update) {
    ctx.run(['fetch', '--prune']);
    ctx.run(['remote', 'set-head', '--auto', remote]);
  }
  const r = ctx.run(['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]);
  const branch = r.code === 0 ? r.stdout.trim().replace(`${remote}/`, '') : undefined;
  if (update && !branch) return undefined;
  return { remote, branch };
}

/**
 * magit--set-default-branch port: rename the old default branch when it
 * exists locally (and the new name is free), then repoint every local
 * branch upstream that referenced it (bare or remote-qualified form).
 */
export function setDefaultBranch(ctx: GitContext, newname: string, oldname: string): void {
  const remote = primaryRemote(ctx);
  if (!remote) throw new Error('Cannot determine primary remote');
  const branches = ctx.run(['for-each-ref', 'refs/heads', '--format=%(refname:short)\t%(upstream:short)'])
    .stdout.split('\n').filter(Boolean)
    .map(line => line.split('\t'))
    .filter(parts => parts.length === 2)
    .map(([b, u]) => ({ branch: b!, upstream: u! }));
  const hasBranch = (name: string): boolean => branches.some(b => b.branch === name);
  if (hasBranch(oldname) && !hasBranch(newname)) {
    ctx.run(['branch', '-m', oldname, newname]);
    for (const b of branches) if (b.branch === oldname) b.branch = newname;
  }
  const newTarget = hasBranch(newname) ? newname : `${remote}/${newname}`;
  for (const b of branches) {
    if (b.upstream === oldname) ctx.run(['branch', '--set-upstream-to', newTarget, b.branch]);
    else if (b.upstream === `${remote}/${oldname}`) ctx.run(['branch', '--set-upstream-to', `${remote}/${newname}`, b.branch]);
  }
}
