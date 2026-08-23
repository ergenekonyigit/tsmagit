// Port of magit-status.el: build the status buffer sections from repository state.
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

/** Build the whole status view. Mirrors magit-status buffer layout order. */
export function buildStatusSections(repo: MagitRepository): Section[] {
  const root = new Section('root');
  // Header
  const header = new Section('header', '');
  header.addLine(headLine(repo));
  if (repo.HEAD?.tag) header.addLine(`Tag:      ${repo.HEAD.tag.name}`);
  if (repo.rebasingState) header.addLine(`Rebasing onto ${repo.rebasingState.onto} (${repo.rebasingState.done.length}/${repo.rebasingState.done.length + repo.rebasingState.todo.length})`);
  if (repo.mergingState) header.addLine(`Merging ${repo.mergingState.mergingBranches.join(', ')}`);
  if (repo.cherryPickingState) header.addLine('Cherry-picking in progress');
  if (repo.revertingState) header.addLine('Reverting in progress');
  if (repo.bisectState) header.addLine('Bisecting in progress' + (repo.bisectState.bad ? ` (bad: ${repo.bisectState.bad})` : ''));
  root.addSection(header);

  if (repo.mergeChanges.length > 0) {
    const s = new Section('unmerged', 'Unmerged into:');
    repo.mergeChanges.forEach(c => s.addSection(fileSection(c, 'unmerged')));
    root.addSection(s);
  }

  const stashes = new Section('stashes', `Stashes:`);
  for (const st of repo.stashes) {
    stashes.addLine(`stash@{${st.index}}  ${st.message}`, { value: st, action: 'stash-show-at-point' });
  }
  if (repo.stashes.length === 0) stashes.addLine("You don't have any stashes", { style: 'dim' });
  root.addSection(stashes);

  if (repo.untrackedFiles.length > 0) {
    const untracked = new Section('untracked', 'Untracked files:');
    repo.untrackedFiles.forEach(c => untracked.addSection(new Section('file', changeLabel(c), { change: c, kind: 'untracked' })));
    root.addSection(untracked);
  }
  if (repo.indexChanges.length > 0 || true) {
    const staged = new Section('staged', 'Staged changes:');
    repo.indexChanges.forEach(c => staged.addSection(fileSection(c, 'staged')));
    if (repo.indexChanges.length === 0) staged.addLine('(no changes)', { style: 'dim' });
    root.addSection(staged);
  }
  if (repo.workingTreeChanges.length > 0 || true) {
    const unstaged = new Section('unstaged', 'Unstaged changes:');
    repo.workingTreeChanges.forEach(c => unstaged.addSection(fileSection(c, 'unstaged')));
    if (repo.workingTreeChanges.length === 0) unstaged.addLine('(no changes)', { style: 'dim' });
    root.addSection(unstaged);
  }

  const pushRemoteName = repo.HEAD?.pushRemote?.remote;
  const upstreamName = repo.HEAD?.upstream ? `${repo.HEAD.upstream.remote}/${repo.HEAD.upstream.name}` : undefined;

  if (repo.unpulledCommits.length > 0 && upstreamName) {
    root.addSection(commitListSection(`Unpulled from ${upstreamName}:`, 'unpulled', repo.unpulledCommits));
  }
  if (repo.unpushedCommits.length > 0 && upstreamName) {
    root.addSection(commitListSection(`Unpushed to ${upstreamName}:`, 'unpushed', repo.unpushedCommits));
  }
  void pushRemoteName;

  if (repo.rebasingState) {
    const rs = repo.rebasingState;
    const done = new Section('rebase-done', `Rebasing onto ${rs.onto} (done):`);
    rs.done.forEach((c, i) => done.addLine(`${i + 1}. ${c.hash.slice(0, 7)} ${c.message}`, { value: c }));
    const todo = new Section('rebase-todo', 'Todo:');
    rs.todo.forEach((c, i) => todo.addLine(`${i + 1}. ${c.hash.slice(0, 7)} ${c.message}`, { value: c }));
    root.addSection(done);
    root.addSection(todo);
  }
  if (repo.mergingState) {
    root.addSection(commitListSection(`Merging ${repo.mergingState.mergingBranches.join(', ')}, bringing in:`, 'merging', repo.mergingState.commits));
  }

  const log = new Section('recent', 'Recent commits:');
  for (const c of repo.log.slice(0, 10)) {
    log.addLine(`${c.hash.slice(0, 7)} ${c.message}`, { value: c, action: 'show-commit' });
  }
  root.addSection(log);

  return [root];
}
