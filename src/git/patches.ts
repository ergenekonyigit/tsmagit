// Plain-patch machinery (port of the pure parts of magit-patch.el):
// range dwim, save-as-patch argument policy, cover-letter path resolution.
import * as path from 'path';

/**
 * magit-patch-create range dwim: a region of N commits formats
 * LAST^..FIRST (last = oldest, first = newest); a single commit X
 * becomes X^..X — unlike stock git format-patch. A range containing
 * `..` passes through unchanged.
 */
export function patchRange(revs: string[]): string | undefined {
  if (revs.length === 0) return undefined;
  if (revs.length === 1) {
    const x = revs[0]!;
    return x.includes('..') ? x : `${x}^..${x}`;
  }
  const first = revs[0]!;
  const last = revs[revs.length - 1]!;
  return `${last}^..${first}`;
}

export type PatchSavePolicy = { kind: 'exclude'; args: string[] } | { kind: 'buffer' } | { kind: 'constant'; args: string[] };

/** Default policy [lisp]: buffer arguments except "--stat"-prefixed ones. */
export const DEFAULT_PATCH_SAVE_POLICY: PatchSavePolicy = { kind: 'exclude', args: ['--stat'] };

/**
 * magit-patch-save argument policy port. The prefix argument overrides:
 * with it, exclude/constant policies use all buffer arguments and the
 * buffer policy uses none.
 */
export function patchSaveArguments(
  bufferArgs: string[],
  policy: PatchSavePolicy,
  prefixArg: boolean,
): string[] {
  switch (policy.kind) {
    case 'buffer':
      return prefixArg ? [] : [...bufferArgs];
    case 'constant':
      return prefixArg ? [...bufferArgs] : [...policy.args];
    case 'exclude':
      return prefixArg
        ? [...bufferArgs]
        : bufferArgs.filter(a => !policy.args.some(x => a.startsWith(x)));
  }
}

function rerollCount(args: string[]): string | undefined {
  const v = args.find(a => a.startsWith('--reroll-count='));
  return v ? v.slice('--reroll-count='.length) : undefined;
}

/**
 * Where `--cover-letter` writes 0000-cover-letter.patch (honoring the
 * reroll count prefix `vN-` and `--output-directory=`), or undefined
 * when no cover letter was requested.
 */
export function coverLetterPath(args: string[], topdir: string): string | undefined {
  if (!args.includes('--cover-letter')) return undefined;
  const name = `${rerollCount(args) ? `v${rerollCount(args)}-` : ''}0000-cover-letter.patch`;
  const dirArg = args.find(a => a.startsWith('--output-directory='));
  const dir = dirArg ? path.resolve(topdir, dirArg.slice('--output-directory='.length)) : topdir;
  return path.join(dir, name);
}
