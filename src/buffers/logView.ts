// Log/reflog/cherry buffer builders (port of magit-log.el rendering).
// One `commit` section per entry: heading `<hash> <refs> <subject>`, body
// carries Author/Date lines and (with -p) the patch. Graph output is fetched
// separately and spliced in front of each commit heading. The optional log
// margin renders age/author before the hash (magit-log-margin).
import { Section } from '../ui/section';
import { Commit } from '../git/models';
import type { GitContext } from '../commands/context';

const FIELD_SEP = '\x1f';
const ENTRY_SEP = '\x1e';
export const LOG_COMMIT_FORMAT =
  `%H${FIELD_SEP}%h${FIELD_SEP}%an${FIELD_SEP}%aI${FIELD_SEP}%s${FIELD_SEP}%D${ENTRY_SEP}`;

export interface LogEntry extends Commit {
  shortHash: string;
  /** Decoration names from %D (e.g. `HEAD -> main`, `tag: v1`, `origin/main`). */
  refs: string[];
}

/** Fetch structured log entries for arbitrary rev/extra args. */
export function fetchLogEntries(ctx: GitContext, args: string[]): LogEntry[] {
  const r = ctx.run(['log', `--format=${LOG_COMMIT_FORMAT}`, '--no-color', ...args]);
  if (r.code !== 0) return [];
  return parseLogEntries(r.stdout);
}

export function parseLogEntries(out: string): LogEntry[] {
  return out
    .split(ENTRY_SEP)
    .map(e => e.replace(/^\n/, ''))
    .filter(e => e.trim())
    .map(e => {
      const [hash, shortHash, authorName, authorDate, subject, refsRaw] = e.split(FIELD_SEP);
      const firstLine = (e.split('\n')[0] ?? '');
      const parts = firstLine.split(FIELD_SEP);
      return {
        hash: parts[0] ?? hash ?? '',
        shortHash: parts[1] ?? shortHash ?? (hash ?? '').slice(0, 7),
        message: parts[4] ?? subject ?? '',
        authorName: parts[2] ?? authorName,
        authorDate: parts[3] ?? authorDate,
        parents: [],
        body: '',
        refs: (parts[5] ?? '').split(',').map(s => s.trim()).filter(Boolean),
      };
    });
}

/**
 * Fetch graph decoration prefixes (`* `, `| * `, …) per commit by running a
 * second graph-only pass over the same revisions and matching short hashes.
 * Pure decoration lines between commits are dropped (terminal simplification).
 */
export function fetchGraphPrefixes(ctx: GitContext, revArgs: string[], limit: number): Map<string, string> {
  const r = ctx.run(['log', '--graph', '--oneline', '--no-color', '-n', String(limit), ...revArgs]);
  const map = new Map<string, string>();
  if (r.code !== 0) return map;
  for (const line of r.stdout.split('\n')) {
    const m = /^([*|\\/\s]+?)\s*([0-9a-f]{7,40}) /.exec(line);
    if (m) map.set(m[2]!, `${m[1]!.replace(/\s+$/, '')} `);
  }
  return map;
}

// ---------- margin (magit-log-margin) ----------

export interface MarginOpts {
  shown: boolean;
  /** `age` | `age-abbreviated` | `date` */
  style: 'age' | 'age-abbreviated' | 'date';
  details: boolean; // show author name
  width?: number;
}

export function defaultMargin(shownInitially = false): MarginOpts {
  return { shown: shownInitially, style: 'age', details: true };
}

/** Humanized age ("3 days ago" / abbreviated "3d"). */
export function ageOf(dateIso: string | undefined, now = new Date()): { text: string; abbrev: string } {
  if (!dateIso) return { text: '', abbrev: '' };
  const t = Date.parse(dateIso);
  if (!Number.isFinite(t)) return { text: '', abbrev: '' };
  let secs = Math.max(0, Math.floor((now.getTime() - t) / 1000));
  const units: Array<[string, number]> = [
    ['year', 31536000], ['month', 2592000], ['week', 604800],
    ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1],
  ];
  const abbr: Record<string, string> = { year: 'y', month: 'm', week: 'w', day: 'd', hour: 'h', minute: 'mn', second: 's' };
  for (const [name, size] of units) {
    const n = Math.floor(secs / size);
    if (n > 0) {
      const plural = n === 1 ? name : `${name}s`;
      return {
        text: n === 1 ? `${n} ${name} ago` : `${n} ${plural} ago`,
        abbrev: `${n}${abbr[name]}`,
      };
    }
  }
  return { text: 'now', abbrev: 'now' };
}

export function marginText(entry: LogEntry, opts: MarginOpts): string {
  if (!opts.shown) return '';
  const age = ageOf(entry.authorDate);
  let cell: string;
  if (opts.style === 'date') cell = (entry.authorDate ?? '').slice(0, 10);
  else cell = opts.style === 'age-abbreviated' ? age.abbrev : age.text;
  const author = opts.details && entry.authorName ? ` ${entry.authorName.slice(0, 10)}` : '';
  return `[${cell}${author}] `;
}

// ---------- section builders ----------

export interface BuildLogOpts {
  extraArgs?: string[];
  limit?: number;
  margin?: MarginOpts;
  /** Graph prefixes per full hash (from fetchGraphPrefixes). */
  graph?: Map<string, string>;
}

/** magit-log-mode buffer: one commit section per entry. */
export function buildLogSections(entries: LogEntry[], opts: BuildLogOpts & { patchesByHash?: Map<string, string[]> }): Section {
  const root = new Section('root');
  const buf = new Section('logbuf', '', undefined);
  root.addSection(buf);
  if (entries.length === 0) buf.addLine('(no commits)', { style: 'dim' });
  for (const e of entries) {
    buf.addSection(buildCommitSection(e, opts));
  }
  return root;
}

export function buildCommitSection(
  e: LogEntry,
  opts: BuildLogOpts & { patchesByHash?: Map<string, string[]> },
): Section {
  const refs = e.refs.join(' ');
  const graph = opts.graph?.get(e.shortHash.slice(0, 7)) ?? '';
  const heading = `${marginText(e, opts.margin ?? defaultMargin())}${graph}${e.shortHash} ${refs ? `${refs} ` : ''}${e.message}`;
  const sec = new Section('commit', heading, e);
  sec.hookName = 'magit-log';
  sec.addLine(`Author: ${e.authorName ?? ''}`);
  sec.addLine(`Date:   ${e.authorDate ?? ''}`);
  for (const line of opts.patchesByHash?.get(e.hash) ?? []) {
    const style = line.startsWith('+') && !line.startsWith('+++') ? 'diff-add'
      : line.startsWith('-') && !line.startsWith('---') ? 'diff-del'
      : line.startsWith('@@') ? 'diff-hunk' : undefined;
    sec.addLine(line, { style });
  }
  return sec;
}

// ---------- reflog ----------

/** Action classes ported from magit-reflog-* faces (lisp-only styling there). */
export type ReflogAction =
  | 'commit' | 'merge' | 'checkout' | 'rebase' | 'reset' | 'clone'
  | 'pull' | 'am' | 'cherry-pick' | 'revert' | 'tag' | 'other';

export function classifyReflog(message: string): ReflogAction {
  const m = message.toLowerCase();
  if (/^commit/.test(m)) return 'commit';
  if (/^merge/.test(m)) return 'merge';
  if (/^checkout/.test(m)) return 'checkout';
  if (/^rebase/.test(m)) return 'rebase';
  if (/^reset/.test(m)) return 'reset';
  if (/^clone/.test(m)) return 'clone';
  if (/^pull/.test(m)) return 'pull';
  if (/^am\b|^am$/.test(m) || m.startsWith('am ')) return 'am';
  if (/^cherry-pick/.test(m)) return 'cherry-pick';
  if (/^revert/.test(m)) return 'revert';
  if (/^tag/.test(m)) return 'tag';
  return 'other';
}

export interface ReflogEntry {
  selector: string; // HEAD@{3}
  hash: string;
  message: string;
  action: ReflogAction;
}

export function parseReflog(out: string): ReflogEntry[] {
  return out.replace(/\n$/, '').split('\n').filter(Boolean).map(line => {
    const [selector, hash, message] = line.split(FIELD_SEP);
    const msg = message ?? '';
    return { selector: selector ?? '', hash: hash ?? '', message: msg, action: classifyReflog(msg) };
  });
}

export function fetchReflog(ctx: GitContext, ref: string | undefined, limit = 200): ReflogEntry[] {
  const args = ref ? ['reflog', 'show', ref] : ['reflog'];
  const r = ctx.run([...args, '-n', String(limit), `--format=%gd${FIELD_SEP}%H${FIELD_SEP}%gs`]);
  if (r.code !== 0) return [];
  return parseReflog(r.stdout);
}

/** Reflog buffer: one `reflog-entry` section per entry, classified. */
export function buildReflogSections(entries: ReflogEntry[]): Section {
  const root = new Section('root');
  const buf = new Section('reflogbuf', '', undefined);
  root.addSection(buf);
  if (entries.length === 0) buf.addLine('(empty reflog)', { style: 'dim' });
  for (const e of entries) {
    const sec = new Section('reflog-entry', `${e.selector} ${e.hash.slice(0, 7)} ${e.message}`, e);
    sec.hookName = `magit-reflog-${e.action}`;
    sec.value = { ...e, actionLabel: e.action };
    buf.addSection(sec);
  }
  return root;
}

// ---------- cherries (magit-cherry) ----------

export interface CherryEntry { marker: '+' | '-'; hash: string; subject: string }

export function parseCherry(out: string): CherryEntry[] {
  return out.replace(/\n$/, '').split('\n').filter(Boolean).map(line => {
    const marker = (line[0] === '-' ? '-' : '+') as '+' | '-';
    const rest = line.slice(1).trim();
    // git cherry -v prints the full hash followed by the subject
    const sp = rest.indexOf(' ');
    const hash = sp >= 0 ? rest.slice(0, sp) : rest;
    const subject = sp >= 0 ? rest.slice(sp + 1).trim() : '';
    return { marker, hash, subject };
  });
}

/** Fetch cherries both ways between HEAD branch and its upstream. */
export function fetchCherries(ctx: GitContext, upstream: string, head = 'HEAD'): { plus: CherryEntry[]; minus: CherryEntry[] } {
  const split = (args: string[]) => {
    const r = ctx.run(['cherry', '-v', ...args]);
    return r.code === 0 ? parseCherry(r.stdout) : [];
  };
  return {
    plus: split([upstream, head]),
    minus: split([head, upstream]).map(c => ({ ...c, marker: c.marker === '+' ? '-' as const : '+' as const })),
  };
}

export function buildCherrySections(upstream: string, headBranch: string, data: { plus: CherryEntry[]; minus: CherryEntry[] }): Section {
  const root = new Section('root');
  const plusSec = new Section('cherry-unmatched',
    `Commits in ${headBranch} not merged into ${upstream}:`);
  plusSec.hookName = 'magit-insert-cherry-unmatched';
  for (const c of data.plus) plusSec.addLine(`${c.marker} ${c.hash} ${c.subject}`, { value: c });
  if (data.plus.length === 0) plusSec.addLine('None', { style: 'dim' });
  const minusSec = new Section('cherry-equivalent',
    `Commits in ${upstream} not merged into ${headBranch}:`);
  minusSec.hookName = 'magit-insert-cherry-equivalent';
  for (const c of data.minus) minusSec.addLine(`${c.marker} ${c.hash} ${c.subject}`, { value: c });
  if (data.minus.length === 0) minusSec.addLine('None', { style: 'dim' });
  root.addSection(plusSec);
  root.addSection(minusSec);
  return root;
}
