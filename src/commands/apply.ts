// Core change operations: staging, unstaging, discarding, applying, reversing.
// Port of magit-apply.el + edamagit stageCommands.
import { GitContext } from './context';
import { MagitChange, MagitChangeHunk } from '../git/models';
import * as fs from 'fs';
import * as path from 'path';
import { createTemporaryMetadataFile } from '../git/repositoryPaths';

/** Build the git apply input for one whole file change (diff incl. header). */
function changePatch(c: MagitChange): string {
  return c.diff ?? '';
}

/** Build the git apply input for a single hunk. */
function hunkPatch(h: MagitChangeHunk): string {
  return h.diffHeader + h.diff + '\n';
}

export function stageAll(ctx: GitContext): number {
  return ctx.run(['add', '-A', '.']).code;
}

export function stageFile(ctx: GitContext, file: string): number {
  return ctx.run(['add', '--', file]).code;
}

export function stageFiles(ctx: GitContext, files: string[]): number {
  return files.length ? ctx.run(['add', '--', ...files]).code : 0;
}

export function unstageFile(ctx: GitContext, file: string): number {
  return ctx.run(['reset', 'HEAD', '--', file]).code;
}

export function unstageFiles(ctx: GitContext, files: string[]): number {
  return files.length ? ctx.run(['reset', 'HEAD', '--', ...files]).code : 0;
}

export function unstageAll(ctx: GitContext): number {
  return ctx.run(['reset', 'HEAD']).code;
}

export function discardFile(ctx: GitContext, file: string): number {
  // staged changes leave the index too; untracked files are deleted
  const st = ctx.run(['status', '--porcelain', '--', file]).stdout;
  const code = st.slice(0, 2);
  if (st.startsWith('??')) {
    fs.rmSync(path.join(ctx.repoRoot, file), { force: true });
    return 0;
  } else if (code[0] !== '.' && code[0] !== '?' && code[0] !== 'U') {
    // index holds a change: restore both index and worktree to HEAD
    const inHead = ctx.run(['cat-file', '-e', `HEAD:${file}`]);
    if (inHead.code === 0) return ctx.run(['checkout', 'HEAD', '--', file]).code;
    const removed = ctx.run(['rm', '--cached', '--force', '--', file]);
    fs.rmSync(path.join(ctx.repoRoot, file), { force: true });
    return removed.code;
  } else {
    return ctx.run(['checkout', '--', file]).code;
  }
}

export function discardUnstagedAll(ctx: GitContext): number {
  const result = ctx.run(['checkout', '--', '.']);
  // remove untracked too? magit discards only tracked by default; keep untracked
  return result.code;
}

export function stageHunk(ctx: GitContext, patch: string): number {
  return ctx.run(['apply', '--cached', '--whitespace=nowarn'], patch).code;
}

export function unstageHunk(ctx: GitContext, patch: string): number {
  return ctx.run(['apply', '--cached', '--reverse', '--whitespace=nowarn'], patch).code;
}

export function discardHunk(ctx: GitContext, patch: string): number {
  return ctx.run(['apply', '--reverse', '--whitespace=nowarn'], patch).code;
}

export function applyPatch(ctx: GitContext, patch: string, index = false): number {
  return ctx.run(['apply', index ? '--index' : '--whitespace=nowarn'], patch).code;
}

export function reversePatch(ctx: GitContext, patch: string, index = false): number {
  return ctx.run(['apply', '--reverse', index ? '--index' : '--whitespace=nowarn'], patch).code;
}

export function patchForChange(c: MagitChange): string { return changePatch(c); }
export function patchForHunk(h: MagitChangeHunk): string { return hunkPatch(h); }

/**
 * Keep-side resolution for unmerged files ([lisp] smerge-keep-*):
 * ours/theirs check out that stage, base writes the :1: ancestor blob;
 * the resolved file is staged afterwards.
 */
export function keepUnmergedSide(ctx: GitContext, file: string, side: 'o' | 'b' | 't'): number {
  if (side === 'b') {
    const content = ctx.run(['cat-file', '-p', `:1:${file}`]);
    if (content.code !== 0) return content.code;
    fs.writeFileSync(path.join(ctx.repoRoot, file), content.stdout);
  } else {
    const checkout = ctx.run(['checkout', side === 'o' ? '--ours' : '--theirs', '--', file]);
    if (checkout.code !== 0) return checkout.code;
  }
  return ctx.run(['add', '--', file]).code;
}

/** Native conflict rebuild ([MAP:ediff] E M): back up the current worktree
 * copy to <file>.orig, then rebuild the file from stages 1/2/3 via
 * `git merge-file`, leaving markers where unresolved. */
export function rebuildConflictFromStages(ctx: GitContext, file: string): number {
  const abs = path.join(ctx.repoRoot, file);
  const temporary = ['ours', 'base', 'theirs'].map(stage =>
    createTemporaryMetadataFile(ctx, `tsmagit-merge-${stage}`));
  if (temporary.some(item => !item)) {
    for (const item of temporary) item?.cleanup();
    return 1;
  }
  const [ours, base, theirs] = temporary as Array<{ path: string; cleanup: () => void }>;
  try { fs.copyFileSync(abs, `${abs}.orig`); } catch { /* no backup source */ }
  try {
    const oursBlob = ctx.run(['cat-file', '-p', `:2:${file}`]);
    const baseBlob = ctx.run(['cat-file', '-p', `:1:${file}`]);
    const theirsBlob = ctx.run(['cat-file', '-p', `:3:${file}`]);
    if (oursBlob.code !== 0) return oursBlob.code;
    if (baseBlob.code !== 0) return baseBlob.code;
    if (theirsBlob.code !== 0) return theirsBlob.code;
    fs.writeFileSync(ours.path, oursBlob.stdout);
    fs.writeFileSync(base.path, baseBlob.stdout);
    fs.writeFileSync(theirs.path, theirsBlob.stdout);
    const r = ctx.run(['merge-file', '-p', '--diff3', ours.path, base.path, theirs.path]);
    fs.writeFileSync(abs, r.stdout);
    return r.code; // >0 = remaining conflicts, output still written
  } finally {
    ours.cleanup();
    base.cleanup();
    theirs.cleanup();
  }
}
