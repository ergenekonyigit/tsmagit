// Port of magit-status.el: the status buffer is assembled by running the
// STATUS_SECTION_HOOKS list (port of magit-status-sections-hook) in order;
// each hook inserts zero or one top-level section tagged with its name so
// `H` can name the hook behind the section at point.
import { Section } from '../ui/section';
import {
  MagitRepository, MagitBranch, MagitChange, ChangeStatus, Commit,
} from '../git/models';
import type { RebaseSequenceInfo } from '../git/rebaseInfo';

/** Face token for a sequence relation word ([lisp] magit-sequence faces). */
function sequenceFaceStyle(word: string): string | undefined {
  switch (word) {
    case 'stop': case 'like': return 'seq-stop';
    case 'join': case 'goal': case 'same': case 'work': return 'seq-part';
    case 'void': case 'poof': case 'gone': return 'seq-drop';
    default: return undefined;
  }
}

const CHANGE_LETTERS: Record<ChangeStatus, string> = {
  [ChangeStatus.Modified]: 'modified',
  [ChangeStatus.Added]: 'new file',
  [ChangeStatus.Deleted]: 'deleted',
  [ChangeStatus.Renamed]: 'renamed',
  [ChangeStatus.Copied]: 'copied',
  [ChangeStatus.Untracked]: 'untracked',
  [ChangeStatus.Unmerged]: 'both modified',
  [ChangeStatus.TypeChanged]: 'typechange',
};

export function changeLabel(c: MagitChange): string {
  const base = `${CHANGE_LETTERS[c.status] ?? c.status}`.padEnd(14);
  const orig = c.oldFile ? `${c.oldFile} -> ` : '';
  return `${base}${orig}${c.file}`;
}

function hunkSection(file: MagitChange): Section | undefined {
  if (!file.hunks || file.hunks.length === 0) return undefined;
  const s = new Section('hunk-group', '', { file: file.file });
  for (const h of file.hunks) {
    const hs = new Section('hunk', h.diff.split('\n')[0]!, { file: file.file, hunk: h });
    hs.hookName = undefined;
    for (const line of h.diff.split('\n').slice(1)) {
      const style = line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-del' : undefined;
      hs.addLine(line, { style, value: { file: file.file, hunk: h, line } });
    }
    s.addSection(hs);
  }
  return s;
}

function fileSection(c: MagitChange, kind: 'unstaged' | 'staged' | 'untracked' | 'unmerged'): Section {
  const fs_ = new Section('file', changeLabel(c), { change: c, kind });
  const hunks = hunkSection(c);
  if (hunks) fs_.addSection(hunks);
  return fs_;
}

function headLine(repo: MagitRepository): string {
  if (repo.detached || !repo.HEAD) {
    return `Head:     ${repo.headCommit ?? 'detached'} (detached)`;
  }
  return `Head:     ${repo.HEAD.name}`;
}

function divergence(ref: MagitBranch['upstream']): string {
  if (!ref) return '';
  const parts: string[] = [];
  if ((ref.ahead?.commits.length ?? 0) > 0) parts.push(`ahead ${ref.ahead!.commits.length}`);
  if ((ref.behind?.commits.length ?? 0) > 0) parts.push(`behind ${ref.behind!.commits.length}`);
  return parts.length ? ` [${parts.join(', ')}]` : '';
}

function commitListSection(title: string, type: string, commits: Commit[], markers?: Record<string, '+' | '-'>): Section {
  const s = new Section(type, title);
  for (const c of commits) {
    const marker = markers?.[c.hash] ? `${markers[c.hash]} ` : '';
    s.addLine(`${marker}${c.hash.slice(0, 7)} ${c.message}`, { value: c, action: 'show-commit' });
  }
  if (commits.length === 0) s.addLine('Nothing to show', { style: 'dim' });
  return s;
}

/** commitListSection variant honoring the log margin (L L in status). */
function marginCommitListSection(title: string, type: string, commits: Commit[], margin: NonNullable<StatusViewOptions['margin']>, markers?: Record<string, '+' | '-'>): Section {
  const s = new Section(type, title);
  for (const c of commits) {
    const marker = markers?.[c.hash] ? `${markers[c.hash]} ` : '';
    const age = ageCell(c.authorDate, margin.style);
    const author = margin.details && c.authorName ? ` ${c.authorName.slice(0, 10)}` : '';
    const prefix = `[${age}${author}] `;
    s.addLine(`${prefix}${marker}${c.hash.slice(0, 7)} ${c.message}`, { value: c, action: 'show-commit' });
  }
  if (commits.length === 0) s.addLine('Nothing to show', { style: 'dim' });
  return s;
}

function ageCell(dateIso: string | undefined, style: 'age' | 'age-abbreviated' | 'date'): string {
  if (!dateIso) return '';
  if (style === 'date') return dateIso.slice(0, 10);
  const t = Date.parse(dateIso);
  if (!Number.isFinite(t)) return '';
  const secs = Math.max(0, Math.floor((Date.now() - t) / 1000));
  const units: Array<[string, number, string]> = [
    ['year', 31536000, 'y'], ['month', 2592000, 'm'], ['week', 604800, 'w'],
    ['day', 86400, 'd'], ['hour', 3600, 'h'], ['minute', 60, 'mn'],
  ];
  for (const [name, size, abbrev] of units) {
    const n = Math.floor(secs / size);
    if (n > 0) {
      return style === 'age-abbreviated'
        ? `${n}${abbrev}`
        : n === 1 ? `1 ${name} ago` : `${n} ${name}s ago`;
    }
  }
  return 'now';
}

export interface StatusSectionHook {
  /** magit-insert-* function name this hook ports. */
  name: string;
  insert: (repo: MagitRepository, opts: StatusViewOptions) => Section | undefined;
}

export interface StatusViewOptions {
  /** Buffer diff file filter (`D F`): restrict listed files. */
  fileFilter?: string[];
  /** magit-status-file-list-limit analog: cap files per section. */
  fileLimit?: number;
  /** magit-log-section-commit-count analog for Recent commits. */
  logSectionCount?: number;
  /** Log margin applied to commit-list rows (Refreshing Logs row). */
  margin?: { shown: boolean; style: 'age' | 'age-abbreviated' | 'date'; details: boolean };
  /** Ordered hook names, mirroring magit-status-sections-hook. */
  hookNames?: string[];
  /** Optional header families controlled by customizing knobs. */
  showRepository?: boolean;
  showRemote?: boolean;
  showUser?: boolean;
}

/** Cap a change list per the buffer's file filter and list limit. */
function applyFileOpts(changes: MagitChange[], opts: StatusViewOptions): MagitChange[] {
  let out = changes;
  if (opts.fileFilter?.length) out = out.filter(c => opts.fileFilter!.includes(c.file));
  if (opts.fileLimit !== undefined && out.length > opts.fileLimit) return out.slice(0, opts.fileLimit);
  return out;
}

export const STATUS_SECTION_HOOKS: StatusSectionHook[] = [
  {
    name: 'magit-insert-status-headers',
    insert: (repo, opts) => {
      const header = new Section('header', '');
      if (repo.statusError) header.addLine(`Error:    ${repo.statusError}`, { style: 'error' });
      if (opts.fileFilter?.length) header.addLine(`Diff:     ${opts.fileFilter.join(', ')}`);
      header.addLine(headLine(repo));
      if (repo.HEAD?.upstream) {
        const u = repo.HEAD.upstream;
        header.addLine(`Upstream: ${u.remote}/${u.name}${divergence(u)}`);
      }
      if (repo.HEAD?.pushRemote) {
        const p = repo.HEAD.pushRemote;
        const same = repo.HEAD.upstream && repo.HEAD.upstream.remote === p.remote
          && repo.HEAD.upstream.name === p.name;
        header.addLine(`Push:     ${p.remote}/${p.name}${divergence(p)}${same ? ' (same as upstream)' : ''}`);
      }
      if (repo.HEAD?.tag) header.addLine(`Tag:      ${repo.HEAD.tag.name}`);
      if (opts.showRepository && repo.repositoryName) header.addLine(`Repository: ${repo.repositoryName}`);
      if (opts.showRemote && repo.remoteName) header.addLine(`Remote:   ${repo.remoteName}`);
      if (opts.showUser && repo.userName) header.addLine(`User:     ${repo.userName}`);
      if (repo.bisectState) header.addLine('Bisecting in progress' + (repo.bisectState.bad ? ` (bad: ${repo.bisectState.bad})` : ''));
      return header;
    },
  },
  {
    name: 'magit-insert-merge-log',
    insert: repo => {
      if (!repo.mergingState) return undefined;
      const s = commitListSection(
        `Merging ${repo.mergingState.mergingBranches.join(', ')}, bringing in:`, 'merging', repo.mergingState.commits);
      s.hookName = 'magit-insert-merge-log';
      return s;
    },
  },
  {
    name: 'magit-insert-rebase-sequence',
    insert: repo => {
      if (!repo.rebasingState) return undefined;
      const rs = repo.rebasingState;
      const rel: RebaseSequenceInfo | undefined = (repo as unknown as { rebaseRelations?: RebaseSequenceInfo }).rebaseRelations;
      const done = new Section('rebase-done', `Rebasing onto ${rs.onto} (${rs.done.length}/${rs.done.length + rs.todo.length}):`);
      rs.done.forEach((c, i) => {
        const entry = rel?.entries.get(c.hash);
        if (entry) {
          // relation word + color coding ([lisp] magit-sequence-insert-commit);
          // a stop/like entry sitting at HEAD keeps the head face
          const style = entry.face === 'head'
            ? 'seq-head'
            : sequenceFaceStyle(entry.word) ?? (entry.face === 'done' ? 'dim' : undefined);
          done.addLine(`${entry.word} ${c.hash.slice(0, 7)} ${c.message}`, {
            value: c,
            style,
          });
        } else {
          done.addLine(`${i + 1}. ${c.hash.slice(0, 7)} ${c.message}`, { value: c });
        }
      });
      if (rel?.onto) {
        const isHead = rel.onto.hash === rs.done[rs.done.length - 1]?.hash;
        done.addLine(`onto ${rel.onto.hash.slice(0, 7)}`, { style: isHead ? 'seq-head' : 'dim' });
      }
      const todo = new Section('rebase-todo', 'Todo:');
      rs.todo.forEach((c, i) => todo.addLine(`${i + 1}. ${c.hash.slice(0, 7)} ${c.message}`, { value: c }));
      done.children.push(todo);
      todo.parent = done;
      done.hookName = 'magit-insert-rebase-sequence';
      return done;
    },
  },
  {
    name: 'magit-insert-am-sequence',
    insert: repo => {
      if (!repo.amState) return undefined;
      const total = repo.amState.total ?? 0;
      const done = repo.amState.done ?? 0;
      const s = new Section('am-done', `Applying patches (${done}/${total}):`);
      s.hookName = 'magit-insert-am-sequence';
      s.addLine(`Patch ${Math.min(done + 1, total || 1)} of ${total || '?'}`, { style: 'dim' });
      return s;
    },
  },
  {
    name: 'magit-insert-sequencer-sequence',
    insert: repo => {
      if (repo.cherryPickingState) {
        const s = commitListSection('Cherry-picking in progress:', 'sequencer', repo.cherryPickingState.commits);
        s.hookName = 'magit-insert-sequencer-sequence';
        return s;
      }
      if (repo.revertingState) {
        const s = commitListSection('Reverting in progress:', 'sequencer', repo.revertingState.commits);
        s.hookName = 'magit-insert-sequencer-sequence';
        return s;
      }
      return undefined;
    },
  },
  {
    name: 'magit-insert-bisect-output',
    insert: repo => {
      const bs = repo.bisectState;
      if (!bs) return undefined;
      const s = new Section('bisect-output', '');
      s.hookName = 'magit-insert-bisect-output';
      if (bs.firstBad) s.addLine(`${bs.firstBad.slice(0, 7)} is the first bad commit`, { style: 'error' });
      else if (bs.remaining !== undefined) s.addLine(`Bisecting: ${bs.remaining} revision${bs.remaining === 1 ? '' : 's'} left to test after this`);
      else s.addLine('Bisecting in progress');
      return s;
    },
  },
  {
    name: 'magit-insert-bisect-rest',
    insert: repo => {
      const bs = repo.bisectState;
      if (!bs || bs.remaining === undefined || bs.remaining === 0) return undefined;
      const s = new Section('bisect-rest', `Bisect Rest (${bs.remaining} revisions left):`);
      s.hookName = 'magit-insert-bisect-rest';
      return s;
    },
  },
  {
    name: 'magit-insert-bisect-log',
    insert: repo => {
      const bs = repo.bisectState;
      if (!bs?.logLines?.length) return undefined;
      const s = new Section('bisect-log', 'Bisect Log:');
      s.hookName = 'magit-insert-bisect-log';
      for (const line of bs.logLines) s.addLine(line);
      return s;
    },
  },
  {
    name: 'magit-insert-worktrees',
    insert: repo => {
      // inserts nothing when only one worktree exists [lisp]
      if (repo.worktrees === undefined || repo.worktrees.length <= 1) return undefined;
      const s = new Section('worktrees', 'Worktrees:');
      s.hookName = 'magit-insert-worktrees';
      for (const w of repo.worktrees) {
        const label = `${w.path}${w.branch ? `  (${w.branch})` : w.detached ? '  (detached)' : ''}`;
        const sec = new Section('worktree', label, { path: w.path, branch: w.branch });
        sec.hookName = 'magit-insert-worktree';
        s.addSection(sec);
      }
      return s;
    },
  },
  {
    name: 'magit-insert-modules',
    insert: repo => {
      if (repo.modules === undefined || repo.modules.length === 0) return undefined;
      const overview = new Section('modules', 'Modules:');
      overview.hookName = 'magit-insert-modules';
      for (const m of repo.modules) {
        const sec = new Section('module',
          `${m.path.padEnd(24)}${(m.branch ?? '-').padEnd(20)}${m.describe ?? ''}`,
          m);
        sec.hookName = 'magit-insert-module';
        overview.addSection(sec);
      }
      return overview;
    },
  },
  {
    name: 'magit-insert-untracked-files',
    insert: (repo, opts) => {
      const files = applyFileOpts(repo.untrackedFiles, opts);
      if (files.length === 0) return undefined;
      const untracked = new Section('untracked', 'Untracked files:');
      files.forEach(c => untracked.addSection(new Section('file', changeLabel(c), { change: c, kind: 'untracked' })));
      untracked.hookName = 'magit-insert-untracked-files';
      return untracked;
    },
  },
  {
    name: 'magit-insert-unstaged-changes',
    insert: (repo, opts) => {
      const wts = applyFileOpts(repo.workingTreeChanges, opts);
      const mergeChanges = applyFileOpts(repo.mergeChanges, opts);
      if (wts.length === 0 && mergeChanges.length === 0) return undefined;
      if (mergeChanges.length > 0) {
        const s = new Section('unmerged', 'Unmerged into:');
        mergeChanges.forEach(c => s.addSection(fileSection(c, 'unmerged')));
        s.hookName = 'magit-insert-unstaged-changes';
        return s;
      }
      const unstaged = new Section('unstaged', 'Unstaged changes:');
      wts.forEach(c => unstaged.addSection(fileSection(c, 'unstaged')));
      unstaged.hookName = 'magit-insert-unstaged-changes';
      return unstaged;
    },
  },
  {
    name: 'magit-insert-staged-changes',
    insert: (repo, opts) => {
      const idx = applyFileOpts(repo.indexChanges, opts);
      if (idx.length === 0) return undefined;
      const staged = new Section('staged', 'Staged changes:');
      idx.forEach(c => staged.addSection(fileSection(c, 'staged')));
      staged.hookName = 'magit-insert-staged-changes';
      return staged;
    },
  },
  {
    name: 'magit-insert-stashes',
    insert: repo => {
      const stashes = new Section('stashes', 'Stashes:');
      stashes.hookName = 'magit-insert-stashes';
      for (const st of repo.stashes) {
        stashes.addLine(`stash@{${st.index}}  ${st.message}`, { value: st, action: 'stash-show-at-point' });
      }
      if (repo.stashes.length === 0) stashes.addLine("You don't have any stashes", { style: 'dim' });
      return stashes;
    },
  },
  {
    // pushremote precedes upstream; vanishes when it equals the upstream
    name: 'magit-insert-unpushed-to-pushremote',
    insert: repo => {
      const pr = repo.HEAD?.pushRemote?.remote;
      const up = repo.HEAD?.upstream?.remote;
      if (!pr || !repo.unpushedCommits.length) return undefined;
      if (up === pr) return undefined;
      const s = commitListSection(`Unpushed to ${pr}:`, 'unpushed-pushremote', repo.unpushedCommits);
      s.hookName = 'magit-insert-unpushed-to-pushremote';
      return s;
    },
  },
  {
    name: 'magit-insert-unpushed-to-upstream-or-recent',
    insert: (repo, opts) => {
      const upstreamName = repo.HEAD?.upstream ? `${repo.HEAD.upstream.remote}/${repo.HEAD.upstream.name}` : undefined;
      if (upstreamName && repo.unpushedCommits.length > 0) {
        const s = opts.margin?.shown
          ? marginCommitListSection(`Unpushed to ${upstreamName}:`, 'unpushed', repo.unpushedCommits, opts.margin, repo.cherryMarkers)
          : commitListSection(`Unpushed to ${upstreamName}:`, 'unpushed', repo.unpushedCommits, repo.cherryMarkers);
        s.hookName = 'magit-insert-unpushed-to-upstream-or-recent';
        return s;
      }
      const log = new Section('recent', 'Recent commits:');
      log.hookName = 'magit-insert-unpushed-to-upstream-or-recent';
      for (const c of repo.log.slice(0, opts.logSectionCount ?? 10)) {
        if (opts.margin?.shown) {
          const age = ageCell(c.authorDate, opts.margin.style);
          const author = opts.margin.details && c.authorName ? ` ${c.authorName.slice(0, 10)}` : '';
          log.addLine(`[${age}${author}] ${c.hash.slice(0, 7)} ${c.message}`, { value: c, action: 'show-commit' });
        } else {
          log.addLine(`${c.hash.slice(0, 7)} ${c.message}`, { value: c, action: 'show-commit' });
        }
      }
      return log;
    },
  },
  {
    // unpulled-from-pushremote precedes unpulled-from-upstream
    name: 'magit-insert-unpulled-from-pushremote',
    insert: repo => {
      const pr = repo.HEAD?.pushRemote;
      const up = repo.HEAD?.upstream;
      if (!pr || !up || pr.remote === up.remote) return undefined;
      const commits = [...pr.behind?.commits ?? []];
      if (commits.length === 0) return undefined;
      const s = commitListSection(`Unpulled from ${pr.remote}/${pr.name}:`, 'unpulled-pushremote', commits);
      s.hookName = 'magit-insert-unpulled-from-pushremote';
      return s;
    },
  },
  {
    name: 'magit-insert-unpulled-from-upstream',
    insert: repo => {
      const upstreamName = repo.HEAD?.upstream ? `${repo.HEAD.upstream.remote}/${repo.HEAD.upstream.name}` : undefined;
      if (!upstreamName || repo.unpulledCommits.length === 0) return undefined;
      const s = commitListSection(`Unpulled from ${upstreamName}:`, 'unpulled', repo.unpulledCommits);
      s.hookName = 'magit-insert-unpulled-from-upstream';
      return s;
    },
  },
];

/** Build the whole status view by running the section hooks in order. */
export function buildStatusSections(repo: MagitRepository, viewOpts: StatusViewOptions = {}): Section[] {
  const root = new Section('root');
  const hooks = viewOpts.hookNames !== undefined
    ? viewOpts.hookNames.map(name => STATUS_SECTION_HOOKS.find(h => h.name === name)).filter(Boolean) as StatusSectionHook[]
    : STATUS_SECTION_HOOKS;
  for (const hook of hooks) {
    const sec = hook.insert(repo, viewOpts);
    if (sec) root.addSection(sec);
  }
  return [root];
}
