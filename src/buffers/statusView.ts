// Port of magit-status.el: the status buffer is assembled by running the
// STATUS_SECTION_HOOKS list (port of magit-status-sections-hook) in order;
// each hook inserts zero or one top-level section tagged with its name so
// `H` can name the hook behind the section at point.
import { Section } from '../ui/section';
import {
  MagitRepository, MagitChange, ChangeStatus, Commit,
} from '../git/models';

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
    return `Head:     ${(repo as unknown as { headCommit?: string }).headCommit ?? 'detached'} (detached)`;
  }
  let line = `Head:     ${repo.HEAD.name}`;
  if (repo.HEAD.upstream) {
    const u = repo.HEAD.upstream;
    const ab: string[] = [];
    if ((repo.HEAD.ahead ?? 0) > 0) ab.push(`ahead ${repo.HEAD.ahead}`);
    if ((repo.HEAD.behind ?? 0) > 0) ab.push(`behind ${repo.HEAD.behind}`);
    line += `${u.remote}/${u.name}${ab.length ? ` [${ab.join(', ')}]` : ''}`;
  }
  return line;
}

function commitListSection(title: string, type: string, commits: Commit[]): Section {
  const s = new Section(type, title);
  for (const c of commits) {
    s.addLine(`${c.hash.slice(0, 7)} ${c.message}`, { value: c, action: 'show-commit' });
  }
  if (commits.length === 0) s.addLine('Nothing to show', { style: 'dim' });
  return s;
}

export interface StatusSectionHook {
  /** magit-insert-* function name this hook ports. */
  name: string;
  insert: (repo: MagitRepository) => Section | undefined;
}

export const STATUS_SECTION_HOOKS: StatusSectionHook[] = [
  {
    name: 'magit-insert-status-headers',
    insert: repo => {
      const header = new Section('header', '');
      header.addLine(headLine(repo));
      if (repo.HEAD?.tag) header.addLine(`Tag:      ${repo.HEAD.tag.name}`);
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
      const done = new Section('rebase-done', `Rebasing onto ${rs.onto} (${rs.done.length}/${rs.done.length + rs.todo.length}):`);
      rs.done.forEach((c, i) => done.addLine(`${i + 1}. ${c.hash.slice(0, 7)} ${c.message}`, { value: c }));
      const todo = new Section('rebase-todo', 'Todo:');
      rs.todo.forEach((c, i) => todo.addLine(`${i + 1}. ${c.hash.slice(0, 7)} ${c.message}`, { value: c }));
      done.children.push(todo);
      todo.parent = done;
      done.hookName = 'magit-insert-rebase-sequence';
      return done;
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
    name: 'magit-insert-untracked-files',
    insert: repo => {
      if (repo.untrackedFiles.length === 0) return undefined;
      const untracked = new Section('untracked', 'Untracked files:');
      repo.untrackedFiles.forEach(c => untracked.addSection(new Section('file', changeLabel(c), { change: c, kind: 'untracked' })));
      untracked.hookName = 'magit-insert-untracked-files';
      return untracked;
    },
  },
  {
    name: 'magit-insert-unstaged-changes',
    insert: repo => {
      if (repo.workingTreeChanges.length === 0 && repo.mergeChanges.length === 0) return undefined;
      if (repo.mergeChanges.length > 0) {
        const s = new Section('unmerged', 'Unmerged into:');
        repo.mergeChanges.forEach(c => s.addSection(fileSection(c, 'unmerged')));
        s.hookName = 'magit-insert-unstaged-changes';
        return s;
      }
      const unstaged = new Section('unstaged', 'Unstaged changes:');
      repo.workingTreeChanges.forEach(c => unstaged.addSection(fileSection(c, 'unstaged')));
      unstaged.hookName = 'magit-insert-unstaged-changes';
      return unstaged;
    },
  },
  {
    name: 'magit-insert-staged-changes',
    insert: repo => {
      if (repo.indexChanges.length === 0) return undefined;
      const staged = new Section('staged', 'Staged changes:');
      repo.indexChanges.forEach(c => staged.addSection(fileSection(c, 'staged')));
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
    name: 'magit-insert-unpushed-to-pushremote',
    insert: repo => {
      const pr = repo.HEAD?.pushRemote?.remote;
      if (!pr || repo.unpushedCommits.length === 0) return undefined;
      const s = commitListSection(`Unpushed to ${pr}:`, 'unpushed-pushremote', repo.unpushedCommits);
      s.hookName = 'magit-insert-unpushed-to-pushremote';
      return s;
    },
  },
  {
    name: 'magit-insert-unpushed-to-upstream-or-recent',
    insert: repo => {
      const upstreamName = repo.HEAD?.upstream ? `${repo.HEAD.upstream.remote}/${repo.HEAD.upstream.name}` : undefined;
      if (upstreamName && repo.unpushedCommits.length > 0) {
        const s = commitListSection(`Unpushed to ${upstreamName}:`, 'unpushed', repo.unpushedCommits);
        s.hookName = 'magit-insert-unpushed-to-upstream-or-recent';
        return s;
      }
      const log = new Section('recent', 'Recent commits:');
      log.hookName = 'magit-insert-unpushed-to-upstream-or-recent';
      for (const c of repo.log.slice(0, 10)) {
        log.addLine(`${c.hash.slice(0, 7)} ${c.message}`, { value: c, action: 'show-commit' });
      }
      return log;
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
export function buildStatusSections(repo: MagitRepository): Section[] {
  const root = new Section('root');
  for (const hook of STATUS_SECTION_HOOKS) {
    const sec = hook.insert(repo);
    if (sec) root.addSection(sec);
  }
  return [root];
}
