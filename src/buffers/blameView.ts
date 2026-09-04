// Blame view (port of magit-blame rendering, addition style): chunks of
// consecutive lines introduced by the same commit become `blame-chunk`
// sections; RET on a chunk recursively visits REV:FILE ([MAP:visit]).
import { Section } from '../ui/section';

export interface BlameChunk {
  hash: string;
  author: string;
  /** ISO date of the authoring commit. */
  date?: string;
  lines: string[];
  startLine: number;
}

export type BlameStyle = 'headings' | 'highlight' | 'lines';
export type BlameKind = 'addition' | 'removal' | 'reverse' | 'echo';

/** Parse `git blame -p` output into ordered chunks. */
export function parseBlamePorcelain(out: string): BlameChunk[] {
  const lines = out.replace(/\n$/, '').split('\n');
  const chunks: BlameChunk[] = [];
  const headers = new Map<string, { author?: string; authorMail?: string; authorTime?: string }>();
  let i = 0;
  while (i < lines.length) {
    const head = /^([0-9a-f]{40}) (\d+) (\d+) (\d+)/.exec(lines[i]!);
    if (!head) break;
    const hash = head[1]!;
    const finalLine = parseInt(head[3]!);
    i++;
    // header metadata lines until a tab-prefixed content line
    while (i < lines.length && !lines[i]!.startsWith('\t')) {
      const m = /^(author(?:-mail|-time)?) (.*)$/.exec(lines[i]!);
      if (m) {
        const h = headers.get(hash) ?? {};
        if (m[1] === 'author') h.author = m[2];
        else if (m[1] === 'author-time') h.authorTime = m[2];
        headers.set(hash, h);
      }
      i++;
    }
    const content = lines[i]?.slice(1) ?? '';
    i++;
    if (content === '' && lines[i - 1] !== undefined && !lines[i - 1]!.startsWith('\t')) continue;
    const meta = headers.get(hash);
    const last = chunks[chunks.length - 1];
    if (last && last.hash === hash && last.startLine + last.lines.length === finalLine) {
      last.lines.push(content);
    } else {
      chunks.push({
        hash,
        author: meta?.author ?? '',
        date: meta?.authorTime ? new Date(parseInt(meta.authorTime) * 1000).toISOString() : undefined,
        lines: [content],
        startLine: finalLine,
      });
    }
  }
  return chunks;
}

export function buildBlameSections(
  chunks: BlameChunk[], file: string, rev: string, style: BlameStyle = 'headings',
): Section {
  const root = new Section('root');
  const info = new Section('blame-info', `Blame ${rev}:${file}`);
  root.addSection(info);
  for (const c of chunks) {
    const age = c.date ? ageAbbrev(c.date) : '';
    const sec = new Section('blame-chunk',
      `${c.hash.slice(0, 7)} ${c.author.slice(0, 16).padEnd(16)}${age.padStart(5)} (${c.lines.length})`,
      { ...c, file, rev });
    sec.headerStyle = style === 'highlight' ? 'current-branch' : 'header';
    for (let i = 0; i < c.lines.length; i++) {
      const prefix = style === 'lines' ? `${String(c.startLine + i).padStart(5)} ` : '  ';
      sec.addLine(`${prefix}${c.lines[i]}`, {
        style: style === 'highlight' && i === 0 ? 'region' : style === 'highlight' ? 'dim' : undefined,
      });
    }
    info.addSection(sec);
  }
  return root;
}

function ageAbbrev(iso: string): string {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
  if (days > 365) return `${Math.floor(days / 365)}y`;
  if (days > 30) return `${Math.floor(days / 30)}mo`;
  if (days > 0) return `${days}d`;
  return 'now';
}
