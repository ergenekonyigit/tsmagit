// Ported from edamagit src/utils/gitTextUtils.ts
import { Commit, MagitChange, MagitChangeHunk, ChangeStatus } from './models';

const LINE_SPLIT = /\r?\n/;
const FINAL_LINE_BREAK = /\r?\n$/;

export class GitTextUtils {
  static diffToHunks = diffToHunks;
  static parseMergeStatus = parseMergeStatus;
  static parseRevListLeftRight = parseRevListLeftRight;
  static parseSequencerTodo = parseSequencerTodo;
  static logFormat = logFormat;
  static parseGitLog = parseGitLog;
}

export function diffToHunks(diff: string, file: string): MagitChangeHunk[] {
  const hunksStart = diff.indexOf('@@');
  if (hunksStart === -1) return [];
  const diffHeader = diff.slice(0, hunksStart);
  return diff
    .replace(FINAL_LINE_BREAK, '')
    .slice(hunksStart)
    .split(/\n(?=^@@.*@@.*$)/m)
    .map(hunkText => ({ diff: hunkText, diffHeader, file }));
}

export function parseNameStatusDiff(zOutput: string): Array<{ status: ChangeStatus; file: string; oldFile?: string }> {
  // git diff --raw -z format: :mode mode hash hash<status>\0path\0[origPath\0]
  const records: Array<{ status: ChangeStatus; file: string; oldFile?: string }> = [];
  const parts = zOutput.split('\0');
  let i = 0;
  while (i < parts.length) {
    const p = parts[i];
    if (!p) { i++; continue; }
    if (p.startsWith(':')) {
      const meta = p.slice(1).split(' ');
      const rawStatus = meta[4] ?? 'M';
      const letter = rawStatus[0].toUpperCase();
      const file = parts[i + 1] ?? '';
      let oldFile: string | undefined;
      if (letter === 'R' || letter === 'C') {
        oldFile = parts[i + 2];
        i += 3;
      } else {
        i += 2;
      }
      records.push({ status: letter as ChangeStatus, file, oldFile });
    } else {
      i++;
    }
  }
  return records;
}

const LOG_FORMAT = '%H%x00%h%x00%an%x00%ae%x00%aI%x00%s%x00%b%x00%P%x01';

export function parseGitLog(logText: string): Commit[] {
  return logText
    .replace(FINAL_LINE_BREAK, '')
    .split('\x01')
    .map(entry => entry.trim())
    .filter(e => e)
    .map(entry => {
      const [hash, shortHash, authorName, authorEmail, authorDate, subject, body, parents] = entry.split('\x00');
      const c: Commit = {
        hash,
        message: subject ?? '',
        parents: (parents ?? '').split(' ').filter(Boolean),
        authorName,
        authorEmail,
        authorDate,
        body: body ?? ''
      };
      void shortHash;
      return c;
    });
}

export function logFormat(): string { return LOG_FORMAT; }

export function parseRevListLeftRight(revList: string): [string[], string[]] {
  const left: string[] = [], right: string[] = [];
  revList.replace(FINAL_LINE_BREAK, '').split(LINE_SPLIT).forEach(line => {
    if (line.startsWith('<')) left.push(line.slice(1));
    else if (line.startsWith('>')) right.push(line.slice(1));
  });
  return [left, right];
}

export function parseMergeStatus(mergeHead: string, mergeMessage: string): [string, string[]] | undefined {
  const mergingBranches = mergeMessage.match(/'(.*?)'/g)?.map(b => b.slice(1, b.length - 1));
  const commit = mergeHead.replace(FINAL_LINE_BREAK, '');
  if (mergingBranches) return [commit, mergingBranches];
}

export function parseSequencerTodo(todo?: string): Commit[] {
  if (!todo) return [];
  return todo.split(LINE_SPLIT)
    .filter(line => line && !line.startsWith('#'))
    .map(line => {
      const [label, hash, ...messageParts] = line.split(' ');
      void label;
      return { hash, message: messageParts.join(' '), parents: [] };
    });
}

export function remoteBranchFullNameToSegments(remoteBranchName?: string): string[] {
  if (remoteBranchName) {
    const [remote, ...nameParts] = remoteBranchName.split('/');
    return [remote, nameParts.join('/')];
  }
  return ['', ''];
}

export function shortHash(hash?: string): string { return (hash ?? '').slice(0, 7); }

export function parsePorcelainStatus(out: string): Array<{ code: string; file: string; origPath?: string }> {
  const lines = out.split('\n');
  const result: Array<{ code: string; file: string; origPath?: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length < 4) continue;
    const code = line.slice(0, 2);
    const rest = line.slice(3);
    if (rest.startsWith('"')) {
      // quoted path with escapes
      let path_ = rest.slice(1);
      while (!path_.endsWith('"') && i + 1 < lines.length) { i++; path_ += '\n' + lines[i]; }
      path_ = path_.replace(/"$/, '');
      result.push({ code, file: unquoteC(path_) });
    } else if (code.includes('R') || code.includes('C')) {
      const [orig, dest] = splitRename(rest);
      result.push({ code, file: dest, origPath: orig });
    } else {
      result.push({ code, file: rest });
    }
  }
  return result;
}

function splitRename(rest: string): [string, string] {
  // rename entries use "old -> new"
  const idx = rest.lastIndexOf(' -> ');
  if (idx === -1) return [rest, rest];
  return [rest.slice(0, idx), rest.slice(idx + 4)];
}

function unquoteC(s: string): string {
  return s.replace(/\\([0-7]{3}|.)/g, (_, esc) => {
    if (/^[0-7]{3}$/.test(esc)) return String.fromCharCode(parseInt(esc, 8));
    const map: Record<string, string> = { n: '\n', t: '\t', '\\': '\\', '"': '"' };
    return map[esc] ?? esc;
  });
}
