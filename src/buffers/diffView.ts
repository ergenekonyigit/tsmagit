// Diff buffer builder (port of magit-diff.el section parsing): turns
// `git diff --no-color` output into file/hunk sections whose values match the
// shapes consumed by the apply-family (stageAtPoint/discardAtPoint/…), so
// s/u/k/a/v/RET work inside diff buffers, not only in status.
import { Section } from '../ui/section';
import { ChangeStatus } from '../git/models';

export interface ParsedHunk {
  diff: string; // "@@ ..." + body
  diffHeader: string; // file-level header lines verbatim
  file: string;
}

export interface ParsedFile {
  file: string;
  oldFile?: string;
  status: ChangeStatus;
  binary: boolean;
  hunks: ParsedHunk[];
}

function statusFor(hasOld: boolean, hasNew: boolean, rename: boolean): ChangeStatus {
  if (rename) return ChangeStatus.Renamed;
  if (hasOld && !hasNew) return ChangeStatus.Deleted;
  if (!hasOld && hasNew) return ChangeStatus.Added;
  return ChangeStatus.Modified;
}

/** Parse unified diff text (one `git diff` invocation) into per-file records. */
export function parseDiffText(text: string): ParsedFile[] {
  const files: ParsedFile[] = [];
  if (!text.trim()) return files;
  const lines = text.replace(/\n$/, '').split('\n');
  let cur: ParsedFile | undefined;
  let headerLines: string[] = [];
  let inHunks = false;
  let hunkLines: string[] | undefined;

  const flushHunk = () => {
    if (!cur || !hunkLines || hunkLines.length === 0) { hunkLines = undefined; return; }
    const body = hunkLines.join('\n');
    cur.hunks.push({ diff: body.startsWith('@@') ? body : `@@\n${body}`, diffHeader: headerLines.join('\n'), file: cur.file });
    hunkLines = undefined;
  };
  const flushFile = () => {
    flushHunk();
    if (cur) files.push(cur);
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flushFile();
      cur = { file: '', status: ChangeStatus.Modified, binary: false, hunks: [] };
      headerLines = [line];
      inHunks = false;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('--- ')) {
      headerLines.push(line);
      continue;
    }
    if (line.startsWith('+++ ')) {
      headerLines.push(line);
      continue;
    }
    if (line.startsWith('rename from ')) {
      cur.oldFile = line.slice('rename from '.length);
      headerLines.push(line);
      continue;
    }
    if (line.startsWith('rename to ')) {
      cur.file = line.slice('rename to '.length);
      cur.status = ChangeStatus.Renamed;
      headerLines.push(line);
      continue;
    }
    if (line.startsWith('new file mode')) {
      headerLines.push(line);
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      headerLines.push(line);
      continue;
    }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      cur.binary = true;
      continue;
    }
    if (line.startsWith('@@')) {
      // resolve path/status lazily from ---/+++ when not a rename
      if (!cur.file) resolvePaths(cur, headerLines);
      inHunks = true;
      hunkLines = [line];
      continue;
    }
    if (inHunks && hunkLines) {
      // everything until the next `diff --git` belongs to the hunk body —
      // word-diff lines do not start with +/- and must not leak into headers
      // (file boundaries are handled by the top-of-loop branch)
      hunkLines.push(line);
      continue;
    }
    headerLines.push(line);
  }
  flushFile();
  for (const f of files) if (!f.file) resolvePaths(f, f.hunks[0]?.diffHeader.split('\n') ?? []);
  return files;
}

function resolvePaths(cur: ParsedFile, headerLines: string[]): void {
  let oldPath: string | undefined;
  let newPath: string | undefined;
  for (const l of headerLines) {
    if (l.startsWith('--- ')) oldPath = gitPath(l.slice(4));
    else if (l.startsWith('+++ ')) newPath = gitPath(l.slice(4));
    else if (l.startsWith('rename from ')) { oldPath = l.slice(12); cur.status = ChangeStatus.Renamed; }
    else if (l.startsWith('rename to ')) newPath = l.slice(10);
  }
  const hasOld = oldPath !== undefined && oldPath !== '/dev/null';
  const hasNew = newPath !== undefined && newPath !== '/dev/null';
  cur.oldFile = hasOld && hasNew && oldPath !== newPath ? oldPath : undefined;
  cur.file = newPath ?? oldPath ?? '';
  if (cur.status !== ChangeStatus.Renamed) {
    cur.status = statusFor(hasOld, hasNew, false);
  }
}

function gitPath(p: string): string {
  p = p.replace(/\t.*$/, '').trim();
  if (p === '/dev/null') return '/dev/null';
  // strip the standard/mnemonic one-letter prefixes defensively
  return p.replace(/^[abciow]\//, '');
}

export type DiffType = 'unstaged' | 'staged' | 'worktree' | 'range' | 'paths' | 'stash' | 'unmerged' | 'commit';

export interface DiffBufferSpec {
  /** Which sides the diff compares; gates stage/unstage availability. */
  kind: DiffType;
  /** Raw args after `diff` used to reproduce the view. */
  args: string[];
}

export interface DiffRenderOptions {
  highlightTrailing?: boolean;
  highlightIndentation?: boolean;
  useIndicatorFaces?: boolean;
  fontifyHunk?: boolean;
  tabWidth?: number;
  statLines?: string[];
}

/**
 * Build diff-mode sections from parsed output. File/hunk values mirror the
 * status-buffer shapes ({change,kind} / {hunk}) so shared commands work.
 */
export function buildDiffSections(files: ParsedFile[], kind: DiffType, opts: DiffRenderOptions = {}): Section {
  const root = new Section('root');
  const bufSec = new Section(kind === 'staged' ? 'diffstaged' : kind === 'unstaged' ? 'diff' : 'diffscope', '');
  root.addSection(bufSec);
  if (opts.statLines?.length) {
    const stat = new Section('diffstat', 'Diffstat:');
    stat.headerStyle = 'hunk-heading';
    for (const line of opts.statLines) stat.addLine(line);
    bufSec.addSection(stat);
  }
  if (files.length === 0) bufSec.addLine('(no changes)', { style: 'dim' });
  const changeKind = kind === 'staged' ? 'staged' : kind === 'unstaged' ? 'unstaged' : undefined;
  for (const f of files) {
    const word = wordFor(f);
    const label = `${word.padEnd(14)}${f.oldFile ? `${f.oldFile} -> ` : ''}${f.file}`;
    const fileSec = new Section('file', label, {
      change: { file: f.file, status: f.status, oldFile: f.oldFile },
      kind: changeKind,
    });
    fileSec.hookName = 'magit-diff';
    if (f.binary) {
      fileSec.addLine('Binary files differ', { style: 'dim' });
    } else {
      for (const h of f.hunks) {
        const hs = new Section('hunk', h.diff.split('\n')[0]!, { file: f.file, hunk: h });
        hs.headerStyle = opts.fontifyHunk ? 'hunk-heading' : 'diff-hunk';
        for (const line of h.diff.split('\n').slice(1)) {
          const rendered = opts.tabWidth && opts.tabWidth > 0 ? expandTabs(line, opts.tabWidth) : line;
          const style = diffLineStyle(rendered, opts);
          hs.addLine(rendered, { style, value: { file: f.file, hunk: h, line } });
        }
        fileSec.addSection(hs);
      }
    }
    bufSec.addSection(fileSec);
  }
  return root;
}

function diffLineStyle(line: string, opts: DiffRenderOptions): string | undefined {
  if (opts.highlightTrailing && /[ \t]+$/.test(line)) return 'diff-whitespace';
  if (line.startsWith('+') && !line.startsWith('+++')) {
    return opts.useIndicatorFaces ? 'diff-indicator-add' : 'diff-add';
  }
  if (line.startsWith('-') && !line.startsWith('---')) {
    return opts.useIndicatorFaces ? 'diff-indicator-del' : 'diff-del';
  }
  if (opts.highlightIndentation && /^[+\-]?\s+\S/.test(line)) return 'diff-indent';
  return undefined;
}

function expandTabs(line: string, tabWidth: number): string {
  let column = 0;
  let out = '';
  for (const char of line) {
    if (char === '\t') {
      const spaces = tabWidth - (column % tabWidth);
      out += ' '.repeat(spaces);
      column += spaces;
    } else {
      out += char;
      column += 1;
    }
  }
  return out;
}

function wordFor(f: ParsedFile): string {
  switch (f.status) {
    case ChangeStatus.Added: return 'new file';
    case ChangeStatus.Deleted: return 'deleted';
    case ChangeStatus.Renamed: return 'renamed';
    case ChangeStatus.Copied: return 'copied';
    default: return 'modified';
  }
}
