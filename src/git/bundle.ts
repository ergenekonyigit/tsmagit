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

/** Lenient parse of the tracking body; undefined when the tag isn't one. */
export function parseTrackingMeta(message: string | undefined): TrackedBundle | undefined {
  if (!isTrackingMessage(message)) return undefined;
  const body = message!.slice(MARKER.length);
  const str = (name: string): string | undefined => {
    const m = new RegExp(`\\(${name} \\. "((?:[^"\\\\]|\\\\.)*)"\\)`).exec(body);
    return m?.[1]?.replace(/\\(.)/g, '$1');
  };
  const list = (name: string): string[] => {
    const m = new RegExp(`\\(${name} \\. \\(([^)]*)\\)\\)`).exec(body);
    if (!m) return [];
    return [...m[1]!.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(x => x[1]!.replace(/\\(.)/g, '$1'));
  };
  const file = str('file');
  const branch = str('branch');
  if (!file || !branch) return undefined;
  return { file, branch, refs: list('refs'), args: list('args') };
}

export function readTrackingMeta(ctx: GitContext, tag: string): TrackedBundle | undefined {
  return parseTrackingMeta(tagMessage(ctx, tag));
}
