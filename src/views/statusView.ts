// Status buffer view — port of edamagit src/views/magitStatusView.ts
import { MagitSection, MagitBuffer } from '../ui/buffer';
import {
  MagitRepository, MagitBranch, MagitChange, ChangeStatus, RefType
} from '../git/models';
import * as fs from 'fs';
import * as path from 'path';

function changeLetter(c: MagitChange): string {
  switch (c.status) {
    case ChangeStatus.Modified: return 'modified  ';
    case ChangeStatus.Added: return 'new file  ';
    case ChangeStatus.Deleted: return 'deleted   ';
    case ChangeStatus.Renamed: return 'renamed   ';
    case ChangeStatus.Copied: return 'copied    ';
    case ChangeStatus.Untracked: return 'untracked ';
    case ChangeStatus.Unmerged: return 'unmerged  ';
    default: return c.status + '         ';
  }
}

export function branchHeaderSection(HEAD: MagitBranch | undefined, repo: MagitRepository): MagitSection {
  const s = new MagitSection('', 'branch');
  if (!HEAD) {
    s.addLine('Head: (no branch)');
    return s;
  }
  const shortHash = HEAD.commit?.slice(0, 7) ?? '';
  let line = `Head: ${shortHash} ${HEAD.name}`;
  if (HEAD.tag?.name) line += ` (tag: ${HEAD.tag.name})`;
  s.addLine(line);
  if (HEAD.upstream) {
    const parts: string[] = [];
    if ((HEAD.ahead ?? 0) > 0) parts.push(`ahead: ${HEAD.ahead}`);
    if ((HEAD.behind ?? 0) > 0) parts.push(`behind: ${HEAD.behind}`);
    s.addLine(`Upstream: ${HEAD.upstream.remote}/${HEAD.upstream.name}${parts.length ? ' (' + parts.join(', ') + ')' : ''}`);
  } else {
    s.addLine('Upstream: (none)');
  }
  void repo;
  return s;
}

export function changeSection(title: string, changes: MagitChange[], actionId: string): MagitSection {
  const s = new MagitSection(`${title} (${changes.length})`, actionId);
  changes.forEach(c => {
    const display = c.oldFile ? `${c.oldFile} -> ${c.file}` : c.file;
    s.addLine(`${changeLetter(c)}${display}`);
  });
  return s;
}

export function commitLines(commits: Array<{ hash?: string; message?: string; authorName?: string; authorDate?: string }>): string[] {
  return commits.map(c => {
    const datePart = c.authorDate ? c.authorDate.slice(0, 10) : '';
    return `${(c.hash ?? '').slice(0, 7)} ${datePart} ${(c.authorName ?? '').padEnd(12)}${c.message ?? ''}`;
  });
}

export function buildStatusBuffer(repo: MagitRepository): MagitBuffer {
  const buf = new MagitBuffer();
  buf.repoRoot = repo.root;

  // Branch header
  buf.sections.push(branchHeaderSection(repo.HEAD, repo));

  // Merging state
  if (repo.mergingState) {
    const s = new MagitSection('Merging', 'merging');
    s.addLine(`Merging from/to: ${repo.mergingState.mergingBranches.join(', ')}`);
    commitLines(repo.mergingState.commits).forEach(l => s.addLine(l));
    buf.sections.push(s);
  }

  // Rebasing state
  if (repo.rebasingState) {
    const rs = repo.rebasingState;
    const s = new MagitSection('Rebasing', 'rebasing');
    s.addLine(`Onto ${rs.onto.slice(0, 7)}${rs.interactive ? ' (interactive)' : ''}`);
    if (rs.done.length) {
      const doneSec = new MagitSection('Done:', 'rebase-done');
      commitLines(rs.done).forEach(l => doneSec.addLine(l));
      s.addSection(doneSec);
    }
    if (rs.todo.length) {
      const todoSec = new MagitSection('Todo:', 'rebase-todo');
      rs.todo.forEach(t => todoSec.addLine(`${t.hash.slice(0, 7)} ${t.message}`));
      s.addSection(todoSec);
    }
    buf.sections.push(s);
  }

  if (repo.cherryPickingState && repo.cherryPickingState.commits.length) {
    const s = new MagitSection('Cherry-picking', 'cherrypicking');
    commitLines(repo.cherryPickingState.commits).forEach(l => s.addLine(l));
    buf.sections.push(s);
  }

  if (repo.revertingState && repo.revertingState.commits.length) {
    const s = new MagitSection('Reverting', 'reverting');
    commitLines(repo.revertingState.commits).forEach(l => s.addLine(l));
    buf.sections.push(s);
  }

  if (repo.bisectState) {
    const s = new MagitSection('Bisecting', 'bisecting');
    if (repo.bisectState.bad) s.addLine(`bad: ${repo.bisectState.bad.slice(0, 7)}`);
    buf.sections.push(s);
  }

  // Untracked files
  if (repo.untrackedFiles.length)
    buf.sections.push(changeSection('Untracked files', repo.untrackedFiles, 'untracked'));

  // Unstaged changes
  if (repo.workingTreeChanges.length)
    buf.sections.push(changeSection('Unstaged changes', repo.workingTreeChanges, 'unstaged'));

  // Staged changes
  if (repo.indexChanges.length)
    buf.sections.push(changeSection('Staged changes', repo.indexChanges, 'staged'));

  // Unmerged into
  if (repo.mergeChanges.length)
    buf.sections.push(changeSection('Unmerged conflicts', repo.mergeChanges, 'unmerged'));

  // Stashes
  if (repo.stashes.length) {
    const s = new MagitSection(`Stashes (${repo.stashes.length})`, 'stashes');
    repo.stashes.forEach(st => s.addLine(`stash@{${st.index}} ${st.message}`));
    buf.sections.push(s);
  }

  // Unpushed commits
  if (repo.unpushedCommits.length) {
    const s = new MagitSection(`Unpushed commits (${repo.unpushedCommits.length})`, 'unpushed');
    commitLines(repo.unpushedCommits).forEach(l => s.addLine(l));
    buf.sections.push(s);
  }

  // Unpulled commits
  if (repo.unpulledCommits.length) {
    const s = new MagitSection(`Unpulled commits (${repo.unpulledCommits.length})`, 'unpulled');
    commitLines(repo.unpulledCommits).forEach(l => s.addLine(l));
    buf.sections.push(s);
  }

  // Recent commits
  const recent = new MagitSection('Recent commits', 'recent');
  commitLines(repo.log).forEach(l => recent.addLine(l));
  buf.sections.push(recent);

  buf.render();
  return buf;
}

/** Resolve the file path under cursor for at-point actions. */
export function fileAtPoint(buffer: MagitBuffer): { file: string; sectionType: string } | undefined {
  const line = buffer.currentLine();
  if (!line) return undefined;
  const text = line.text.trim();
  // match "statusword path" lines produced by changeSection
  const m = /^(?:modified|new file|deleted|renamed|copied|untracked|unmerged)\s+(.*)$/.exec(text);
  if (!m) return undefined;
  let file = m[1];
  if (file.includes(' -> ')) file = file.split(' -> ')[1];
  return { file, sectionType: line.sectionPath.find(s => s.type)?.type ?? '' };
}

export function hashAtPoint(buffer: MagitBuffer): string | undefined {
  const line = buffer.currentLine();
  if (!line) return undefined;
  const m = /\b([0-9a-f]{7})\b/.exec(line.text);
  return m?.[1];
}
