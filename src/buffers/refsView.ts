// References buffer builders (port of magit-refs.el / magit-show-refs).
// Layout: local branches -> remote branches grouped per remote -> tags, every
// row carrying the focus-column marker (*, N<, N>, =) and optional ahead/
// behind counts against the comparison rev ([MAP] point ruling: sort key and
// switch-to-repository-buffer live in the repository-list buffer below).
import { Section } from '../ui/section';
import { MagitRepository } from '../git/models';
import type { GitContext } from '../commands/context';

export interface RefRow {
  /** Display name without remote prefix for remote branches. */
  name: string;
  fullName: string;
  isRemote: boolean;
  isTag: boolean;
}

export interface RefsOpts {
  /** Rev all others are compared with (HEAD / branch / other rev). */
  focus: string;
  /** magit-refs-show-commit-count: which rows get ahead/behind counts. */
  showCommitCount: 'all' | 'branch' | 'none';
  /** Ordered hook names, mirroring magit-refs-sections-hook. */
  hookNames?: string[];
}

export interface AheadBehind { ahead: number; behind: number }

/** Commits the ref has over focus (ahead) and vice versa (behind). */
export function aheadBehind(ctx: GitContext, focus: string, ref: string): AheadBehind {
  const r = ctx.run(['rev-list', '--left-right', '--count', `${focus}...${ref}`]);
  if (r.code !== 0) return { ahead: 0, behind: 0 };
  const [left, right] = r.stdout.trim().split(/\s+/);
  return { ahead: parseInt(right ?? '0') || 0, behind: parseInt(left ?? '0') || 0 };
}

function focusMarker(ab: AheadBehind | undefined, isFocus: boolean, width = 5): string {
  if (isFocus) return '*'.padEnd(width);
  if (!ab) return ' '.padEnd(width);
  if (ab.ahead > 0) return `<${ab.ahead}`.padEnd(width);
  if (ab.behind > 0) return `${ab.behind}>`.padEnd(width);
  return '='.padEnd(width);
}

function tipSummary(ctx: GitContext, ref: string): string {
  const r = ctx.run(['show', '-s', '--format=%s', ref]);
  return r.code === 0 ? r.stdout.trim() : '';
}

function countColumn(
  repo: MagitRepository,
  focus: string,
  isFocus: boolean,
  ab: AheadBehind | undefined,
  show: boolean,
): string {
  if (!show) return '';
  if (isFocus) return focus === 'HEAD' || focus === repo.HEAD?.name ? '@@' : '#';
  if (!ab) return '';
  return String(ab.ahead);
}

function upstreamText(ctx: GitContext, branch: string): string {
  const remote = ctx.config(`branch.${branch}.remote`);
  const merge = ctx.config(`branch.${branch}.merge`);
  if (!remote || !merge) return '';
  const target = merge.replace(/^refs\/heads\//, '');
  const short = remote === '.' ? target : `${remote}/${target}`;
  if (remote === '.') return ` ${short}`;
  const ab = aheadBehind(ctx, branch, short);
  const count = ab.ahead === 0 && ab.behind === 0 ? '=' : `${ab.ahead}>${ab.behind}<`;
  return ` ${short} [${count}]`;
}

/**
 * Build the whole references view. `tips` maps full ref names to tip hashes;
 * pass precomputed data to keep tests hermetic.
 */
export function buildRefsSections(
  repo: MagitRepository,
  ctx: GitContext,
  opts: RefsOpts,
): Section {
  const root = new Section('root');
  const hasHook = (name: string): boolean => !opts.hookNames || opts.hookNames.includes(name);
  const head = new Section('refs-head', `Refs (${opts.focus}):`);
  head.hookName = 'magit-show-refs';
  if (hasHook('magit-show-refs')) root.addSection(head);

  const width = Math.max(10, ...repo.branches.map(b => b.name.length)) + 2;

  // Local branches (magit-insert-local-branches)
  const localSec = new Section('branches', 'Local branches:');
  localSec.hookName = 'magit-insert-local-branches';
  for (const b of repo.branches) {
    if (!hasHook('magit-insert-local-branch')) continue;
    const isFocus = b.name === opts.focus || `refs/heads/${b.name}` === opts.focus
      || (opts.focus === 'HEAD' && b.name === repo.HEAD?.name);
    const ab = !isFocus && opts.showCommitCount !== 'none'
      ? aheadBehind(ctx, opts.focus, b.name)
      : undefined;
    const sec = new Section('branch',
      `${focusMarker(ab, isFocus)}${b.name.padEnd(width)}${(b.commit ?? '').slice(0, 7)} ${tipSummary(ctx, b.name)}${upstreamText(ctx, b.name)} ${countColumn(repo, opts.focus, isFocus, ab, opts.showCommitCount === 'branch')}`.trimEnd(),
      { ref: b, kind: 'local', ab });
    sec.hookName = 'magit-insert-local-branch';
    sec.headerStyle = isFocus ? 'current-branch' : 'local-branch';
    localSec.addSection(sec);
  }
  if (hasHook('magit-insert-local-branches')) root.addSection(localSec);

  // Remote branches grouped per remote (magit-insert-remote-branches)
  for (const remote of repo.remotes) {
    if (!hasHook('magit-insert-remote-branches')) continue;
    const rs = new Section('remotes', `Remote branches (${remote.name}):`);
    rs.hookName = 'magit-insert-remote-branches';
    for (const rb of remote.branches) {
      const shortName = rb.name.startsWith(`${remote.name}/`) ? rb.name.slice(remote.name.length + 1) : rb.name;
      const isFocus = rb.name === opts.focus;
      const ab = !isFocus && opts.showCommitCount !== 'none'
        ? aheadBehind(ctx, opts.focus, rb.name)
        : undefined;
      if (!hasHook('magit-insert-remote-branch')) continue;
      const sec = new Section('branch',
        `${focusMarker(ab, isFocus)}${shortName.padEnd(width)}${(rb.commit ?? '').slice(0, 7)} ${tipSummary(ctx, rb.name)} ${countColumn(repo, opts.focus, isFocus, ab, opts.showCommitCount === 'branch')}`.trimEnd(),
        { ref: rb, kind: 'remote', ab });
      sec.hookName = 'magit-insert-remote-branch';
      sec.headerStyle = isFocus ? 'current-branch' : 'remote-branch';
      rs.addSection(sec);
    }
    root.addSection(rs);
  }

  // Tags (magit-insert-tags)
  const tags = new Section('tags', 'Tags:');
  tags.hookName = 'magit-insert-tags';
  for (const t of repo.tags) {
    if (!hasHook('magit-insert-tag')) continue;
    const ab = opts.showCommitCount === 'all' ? aheadBehind(ctx, opts.focus, t.name) : undefined;
    const sec = new Section('tag',
      `${focusMarker(opts.showCommitCount === 'all' ? ab : undefined, false)}${t.name.padEnd(width)}${(t.commit ?? '').slice(0, 7)} ${tipSummary(ctx, t.name)} ${countColumn(repo, opts.focus, false, ab, opts.showCommitCount === 'all')}`.trimEnd(),
      { ref: t, kind: 'tag', ab });
    sec.hookName = 'magit-insert-tag';
    sec.headerStyle = 'tag';
    tags.addSection(sec);
  }
  if (hasHook('magit-insert-tags')) root.addSection(tags);
  return root;
}

// ---------- repository list (magit-list-repositories) ----------

export interface RepoListEntry {
  path: string;
  name: string;
  branch?: string;
  dirty?: boolean;
  marked?: boolean;
}

/** Discover repositories under configured roots (`tsmagit.repository-directories`). */
export function discoverRepositories(ctx: GitContext, depth = 2): string[] {
  const cfg = ctx.config('tsmagit.repository-directories');
  if (!cfg) return [];
  const roots = cfg.split(/[:;,]/).map(s => s.trim()).filter(Boolean);
  const fs = require('fs');
  const path = require('path');
  const found: string[] = [];
  const walk = (dir: string, d: number) => {
    let entries: string[] = [];
    try { entries = fs.readdirSync(dir); } catch { return; }
    if (entries.includes('.git')) { found.push(dir); return; }
    if (d <= 0) return;
    for (const e of entries) {
      if (e.startsWith('.') || e === 'node_modules') continue;
      walk(path.join(dir, e), d - 1);
    }
  };
  for (const r of roots) walk(r, depth);
  return found.sort();
}

export function buildRepoListEntries(ctx: GitContext, paths: string[]): RepoListEntry[] {
  return paths.map(p => {
    const name = p.split('/').filter(Boolean).pop() ?? p;
    const probe = ctx.run(['-C', p, 'branch', '--show-current']);
    const status = ctx.run(['-C', p, 'status', '--porcelain']);
    return {
      path: p,
      name,
      branch: probe.code === 0 ? probe.stdout.trim() : undefined,
      dirty: status.code === 0 && status.stdout.trim() !== '',
    };
  });
}

export function buildRepoListSection(entries: RepoListEntry[]): Section {
  const root = new Section('root');
  const list = new Section('repolist', 'Repositories:');
  list.hookName = 'magit-list-repositories';
  const width = Math.max(8, ...entries.map(e => e.name.length)) + 2;
  if (entries.length === 0) {
    list.addLine('No repositories (set tsmagit.repository-directories)', { style: 'dim' });
  }
  for (const e of entries) {
    const flag = e.dirty ? '*' : ' ';
    const mark = e.marked ? '#' : ' ';
    const sec = new Section('reporef',
      `${mark}${flag} ${e.name.padEnd(width)}${(e.branch ?? '?').padEnd(20)}${e.path}`,
      e);
    list.addSection(sec);
  }
  root.addSection(list);
  return root;
}

/** Sort entries by column; cycles asc/desc via key presses (point ruling). */
export function sortRepoEntries(entries: RepoListEntry[], column: number, ascending: boolean): RepoListEntry[] {
  const key = (e: RepoListEntry): string => {
    switch (column) {
      case 0: return e.marked ? '0' : '1';
      case 1: return e.name.toLowerCase();
      case 2: return e.branch?.toLowerCase() ?? '';
      default: return e.path.toLowerCase();
    }
  };
  return [...entries].sort((a, b) => (ascending ? 1 : -1) * key(a).localeCompare(key(b)));
}
