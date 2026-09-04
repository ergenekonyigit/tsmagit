// Bundle machinery (magit-bundle.el port): create/verify/list-heads plus
// tracked bundles whose metadata rides in an annotated tag message under a
// `;; git-bundle tracking` marker (upstream stores a plist there; we keep
// the same header and a readable s-expr-shaped body).
import { GitContext } from '../commands/context';

export interface TrackedBundle {
  file: string;
  branch: string;
  refs: string[];
  args: string[];
}

export function runBundle(
  ctx: GitContext,
  subcommand: 'create' | 'verify' | 'list-heads',
  file: string,
  refs: string[] = [],
  args: string[] = [],
): { code: number; stdout: string; stderr: string } {
  return ctx.run(['bundle', subcommand, file, ...refs, ...args]);
}

/** Contents of the tag message (for tracked-bundle parsing). */
export function tagMessage(ctx: GitContext, tag: string): string | undefined {
  const r = ctx.run(['for-each-ref', '--format=%(contents)', `refs/tags/${tag}`]);
  return r.code === 0 ? r.stdout : undefined;
}

const MARKER = ';; git-bundle tracking';

/**
 * Serialize tracking metadata exactly like upstream's shape: marker line +
 * `((file . "...") (branch . "...") (refs . (...)) (args . (...)))`.
 */
export function formatTrackingMeta(meta: TrackedBundle): string {
  const q = (s: string) => JSON.stringify(s);
  return [
    MARKER,
    `((file . ${q(meta.file)})`,
    `  (branch . ${q(meta.branch)})`,
    `  (refs . (${meta.refs.map(q).join(' ')}))`,
    `  (args . (${meta.args.map(q).join(' ')})))`,
    '',
  ].join('\n');
}

export function isTrackingMessage(message: string | undefined): boolean {
  return !!message && message.startsWith(MARKER);
}

type SExpr = string | SExpr[];

/** Parse the small alist-shaped expression used by Magit's tag message. */
function readSExpr(input: string): SExpr | undefined {
  let index = 0;
  const skipSpace = () => {
    while (/\s/.test(input[index] ?? '')) index++;
  };
  const parse = (): SExpr | undefined => {
    skipSpace();
    const ch = input[index];
    if (ch === '(') {
      index++;
      const values: SExpr[] = [];
      while (true) {
        skipSpace();
        if (input[index] === ')') { index++; return values; }
        if (index >= input.length) return undefined;
        if (input[index] === '.') { index++; continue; } // dotted alist pair
        const value = parse();
        if (value === undefined) return undefined;
        values.push(value);
      }
    }
    if (ch === '"') {
      index++;
      let value = '';
      while (index < input.length) {
        const next = input[index++]!;
        if (next === '"') return value;
        if (next === '\\' && index < input.length) {
          const escaped = input[index++]!;
          value += escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : escaped === 't' ? '\t' : escaped;
        } else value += next;
      }
      return undefined;
    }
    const start = index;
    while (index < input.length && !/[\s()]/.test(input[index]!)) index++;
    return index > start ? input.slice(start, index) : undefined;
  };
  return parse();
}

/** Lenient parse of the tracking body; accepts dotted and proper alists. */
export function parseTrackingMeta(message: string | undefined): TrackedBundle | undefined {
  if (!isTrackingMessage(message)) return undefined;
  const expression = readSExpr(message!.slice(MARKER.length));
  if (!Array.isArray(expression)) return undefined;
  const rowFor = (name: string): SExpr[] | undefined => {
    const row = expression.find(item => Array.isArray(item) && item[0] === name);
    return Array.isArray(row) ? row : undefined;
  };
  const stringValue = (name: string): string | undefined => {
    const value = rowFor(name)?.[1];
    return typeof value === 'string' ? value : undefined;
  };
  const list = (name: string): string[] => {
    const row = rowFor(name);
    if (!row) return [];
    const values = row.length === 2 && Array.isArray(row[1]) ? row[1] : row.slice(1);
    return values.filter((item): item is string => typeof item === 'string');
  };
  const file = stringValue('file');
  const branch = stringValue('branch');
  if (!file || !branch) return undefined;
  return { file, branch, refs: list('refs'), args: list('args') };
}

export function readTrackingMeta(ctx: GitContext, tag: string): TrackedBundle | undefined {
  return parseTrackingMeta(tagMessage(ctx, tag));
}
