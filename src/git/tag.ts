// Tag machinery (magit-tag.el port): release-tag dwim, version parsing and
// bidirectional prune sets. The release regexp mirrors
// `magit-release-tag-regexp`; a config override (tsmagit.release-tag-regexp)
// provides the configurable equivalent the inventory flagged.
import { GitContext } from '../commands/context';

/** Port of `magit-release-tag-regexp`: group 1 = optional prefix
 * (v/version/r/release + separator), group 2 = version string. */
export const RELEASE_TAG_REGEXP =
  /^((?:v(?:ersion)?|r(?:elease)?)[-_/]?)?([0-9]+(?:\.[0-9]+)*(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?)$/;

function releaseRegexp(ctx: GitContext): RegExp {
  const custom = ctx.config('tsmagit.release-tag-regexp');
  return custom ? new RegExp(custom) : RELEASE_TAG_REGEXP;
}

/** Port of `magit-tag-version-regexp-alist` weights: suffix tokens rank a
 * release below every plain number of the same numeric prefix. */
const VERSION_SUFFIX_WEIGHTS: Array<[RegExp, number]> = [
  [/^[-._+ ]?snapshot\.?$/i, -4],
  [/^[-._+]$/, -4],
  [/^[-._+ ]?(cvs|git|bzr|svn|hg|darcs)\.?$/i, -4],
  [/^[-._+ ]?unknown\.?$/i, -4],
  [/^[-._+ ]?alpha\.?$/i, -3],
  [/^[-._+ ]?beta\.?$/i, -2],
  [/^[-._+ ]?(pre|rc)\.?$/i, -1],
];

function versionTokenWeight(token: string): number {
  if (/^\d+$/.test(token)) return parseInt(token, 10);
  for (const [re, w] of VERSION_SUFFIX_WEIGHTS) if (re.test(token)) return w;
  return -5; // unknown qualifiers sort below known ones (version-list-< shape)
}

/** version-to-list analog: compare numeric and qualifier components separately.
 * In particular, 1.2.3-rc1 must remain newer than 1.2.2 but older than
 * 1.2.3; splitting only on dots loses that ordering. */
export function versionToList(ver: string): number[] {
  return (ver.match(/\d+|[a-z]+/gi) ?? []).map(versionTokenWeight);
}

export function versionListLess(a: number[], b: number[]): boolean {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

export interface Release {
  /** Version string without prefix. */
  ver: string;
  tag: string;
  message: string;
}

/**
 * Port of `magit--list-releases`: parse `git tag -n`, keep tags matching the
 * release regexp, order highest-first by version list.
 */
export function listReleases(ctx: GitContext): Release[] {
  const re = releaseRegexp(ctx);
  const out: Release[] = [];
  const r = ctx.run(['tag', '-n']);
  for (const line of r.stdout.split('\n')) {
    if (!line.trim()) continue;
    const m = /^\s*(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const tm = re.exec(m[1]!);
    if (!tm) continue;
    out.push({ ver: tm[2]!, tag: m[1]!, message: m[2] ?? '' });
  }
  out.sort((a, b) => {
    const va = versionToList(a.ver);
    const vb = versionToList(b.ver);
    if (versionListLess(va, vb)) return 1;
    if (versionListLess(vb, va)) return -1;
    return a.tag < b.tag ? 1 : a.tag > b.tag ? -1 : 0;
  });
  return out;
}

/** Highest existing release (previous tag), or undefined. */
export function previousRelease(ctx: GitContext): Release | undefined {
  return listReleases(ctx)[0];
}

/** Version embedded in a "Release version X.Y.Z" commit subject [lisp]. */
export function releaseCommitVersion(subject: string): string | undefined {
  const m = /^Release version (.+)$/.exec(subject);
  return m?.[1];
}

export interface ReleaseProposal {
  tag: string;
  ver: string;
  /** Proposed annotation; present only when an annotate-ish arg is set. */
  msg?: string;
  /** First-release flow forces --edit [lisp]. */
  forceEdit?: boolean;
}

export interface ReleasePromptUi {
  /** read-string with initial input (the prompt prefill). */
  readString(prompt: string, initial: string): Promise<string>;
}

/**
 * Port of the `magit-tag-release` interactive spec up to the final git call:
 * computes the proposed tag name and, for annotated/sign variants, the
 * substituted message. The caller owns prompting when no previous tag or no
 * commit-message version exists (read-string flows).
 */
export async function proposeRelease(
  ctx: GitContext,
  args: string[],
  ui: ReleasePromptUi,
): Promise<ReleaseProposal | undefined> {
  const prev = previousRelease(ctx);
  const pver = prev?.ver;
  const ptag = prev?.tag;
  const pmsg = prev?.message ?? '';
  const headSubject = ctx.run(['show', '-s', '--format=%s', 'HEAD']).stdout.trim();
  let ver = releaseCommitVersion(headSubject);
  let tag: string;
  let forceEdit = false;
  if (!ptag) {
    // First release: force review via --edit; seed from the commit version.
    forceEdit = true;
    const initial = ver && /^[0-9]/.test(ver) ? `v${ver}` : ver ?? '';
    tag = await ui.readString('Create first release tag: ', initial);
    if (!tag) return undefined;
  } else if (ver) {
    const pm = ptag ? releaseRegexp(ctx).exec(ptag) : undefined;
    tag = `${pm?.[1] ?? ''}${ver}`;
  } else {
    tag = await ui.readString(`Create release tag (previous was ${ptag}): `, ptag!);
    if (!tag) return undefined;
  }
  const tm = releaseRegexp(ctx).exec(tag);
  if (!tm) { throw new Error(`${tag} is not a valid release tag name`); }
  ver = tm[2]!;
  const annotateish = args.some(a =>
    a === '--annotate' || a === '--sign' || a === '--local-user' || a.startsWith('--local-user='));
  let msg: string | undefined;
  if (annotateish) {
    if (pver && pmsg.includes(pver)) {
      msg = pmsg.split(pver).join(ver);
    } else if (ptag && pmsg.includes(ptag)) {
      msg = pmsg.split(ptag).join(tag);
    } else {
      const base = ctx.repoRoot.split('/').filter(Boolean).pop() ?? '';
      msg = `${base.charAt(0).toUpperCase()}${base.slice(1)} ${ver}`;
    }
  }
  return { tag, ver, msg, forceEdit };
}

export interface TagPruneSets {
  /** Tags existing locally but missing on REMOTE. */
  localOnly: string[];
  /** Tags existing on REMOTE but missing locally. */
  remoteOnly: string[];
}

/** Bidirectional prune sets for `magit-tag-prune`. */
export function pruneSets(ctx: GitContext, remote: string): TagPruneSets | 'error' {
  const r = ctx.run(['ls-remote', '--tags', remote]);
  if (r.code !== 0) return 'error';
  const remoteNames = new Set(
    r.stdout.split('\n').filter(Boolean)
      .map(l => l.split('\t')[1]!.replace(/^refs\/tags\//, '').replace(/\^\{\}$/, '')),
  );
  const local = ctx.run(['tag', '-l']).stdout.split('\n').map(s => s.trim()).filter(Boolean);
  return {
    localOnly: local.filter(t => !remoteNames.has(t)),
    remoteOnly: [...remoteNames].filter(t => !local.includes(t)).sort(),
  };
}
