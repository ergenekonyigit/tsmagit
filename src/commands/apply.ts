// Core change operations: staging, unstaging, discarding, applying, reversing.
// Port of magit-apply.el + edamagit stageCommands.
import { GitContext } from './context';
import { MagitChange, MagitChangeHunk } from '../git/models';
import * as fs from 'fs';
import * as path from 'path';

/** Build the git apply input for one whole file change (diff incl. header). */
function changePatch(c: MagitChange): string {
  return c.diff ?? '';
}

/** Build the git apply input for a single hunk. */
function hunkPatch(h: MagitChangeHunk): string {
  return h.diffHeader + h.diff + '\n';
}

export function stageAll(ctx: GitContext): void {
  ctx.run(['add', '-A', '.']);
}

export function stageFile(ctx: GitContext, file: string): void {
  ctx.run(['add', '--', file]);
}

export function stageFiles(ctx: GitContext, files: string[]): void {
  if (files.length) ctx.run(['add', '--', ...files]);
}

export function unstageFile(ctx: GitContext, file: string): void {
  ctx.run(['reset', 'HEAD', '--', file]);
}

export function unstageFiles(ctx: GitContext, files: string[]): void {
  if (files.length) ctx.run(['reset', 'HEAD', '--', ...files]);
}

export function unstageAll(ctx: GitContext): void {
  ctx.run(['reset', 'HEAD']);
}

export function discardFile(ctx: GitContext, file: string): void {
  // staged changes leave the index too; untracked files are deleted
  const st = ctx.run(['status', '--porcelain', '--', file]).stdout;
  const code = st.slice(0, 2);
  if (st.startsWith('??')) {
    fs.rmSync(path.join(ctx.repoRoot, file), { force: true });
  } else if (code[0] !== '.' && code[0] !== '?' && code[0] !== 'U') {
    // index holds a change: restore both index and worktree to HEAD
    const inHead = ctx.run(['cat-file', '-e', `HEAD:${file}`]);
    if (inHead.code === 0) ctx.run(['checkout', 'HEAD', '--', file]);
    else { ctx.run(['rm', '--cached', '--force', '--', file]); fs.rmSync(path.join(ctx.repoRoot, file), { force: true }); }
  } else {
    ctx.run(['checkout', '--', file]);
  }
}

export function discardUnstagedAll(ctx: GitContext): void {
  ctx.run(['checkout', '--', '.']);
  // remove untracked too? magit discards only tracked by default; keep untracked
}

export function stageHunk(ctx: GitContext, patch: string): void {
  ctx.run(['apply', '--cached', '--whitespace=nowarn'], patch);
}

export function unstageHunk(ctx: GitContext, patch: string): void {
  ctx.run(['apply', '--cached', '--reverse', '--whitespace=nowarn'], patch);
}

export function discardHunk(ctx: GitContext, patch: string): void {
  ctx.run(['apply', '--reverse', '--whitespace=nowarn'], patch);
}

export function applyPatch(ctx: GitContext, patch: string, index = false): void {
  ctx.run(['apply', index ? '--index' : '--whitespace=nowarn'], patch);
}

export function reversePatch(ctx: GitContext, patch: string, index = false): void {
  ctx.run(['apply', '--reverse', index ? '--index' : '--whitespace=nowarn'], patch);
}

export function patchForChange(c: MagitChange): string { return changePatch(c); }
export function patchForHunk(h: MagitChangeHunk): string { return hunkPatch(h); }

/**
 * Keep-side resolution for unmerged files ([lisp] smerge-keep-*):
 * ours/theirs check out that stage, base writes the :1: ancestor blob;
 * the resolved file is staged afterwards.
 */
export function keepUnmergedSide(ctx: GitContext, file: string, side: 'o' | 'b' | 't'): void {
  if (side === 'b') {
    const content = ctx.run(['cat-file', '-p', `:1:${file}`]);
    fs.writeFileSync(path.join(ctx.repoRoot, file), content.stdout);
  } else {
    ctx.run(['checkout', side === 'o' ? '--ours' : '--theirs', '--', file]);
  }
  ctx.run(['add', '--', file]);
}

/** Native conflict rebuild ([MAP:ediff] E M): back up the current worktree
 * copy to <file>.orig, then rebuild the file from stages 1/2/3 via
 * `git merge-file`, leaving markers where unresolved. */
export function rebuildConflictFromStages(ctx: GitContext, file: string): number {
  const abs = path.join(ctx.repoRoot, file);
  const tmp = (stage: string) => path.join(ctx.repoRoot, '.git', `tsmagit-merge-${stage}`);
  try { fs.copyFileSync(abs, `${abs}.orig`); } catch { /* no backup source */ }
  const ours = tmp('ours'), base = tmp('base'), theirs = tmp('theirs');
  fs.writeFileSync(ours, ctx.run(['cat-file', '-p', `:2:${file}`]).stdout);
  fs.writeFileSync(base, ctx.run(['cat-file', '-p', `:1:${file}`]).stdout);
  fs.writeFileSync(theirs, ctx.run(['cat-file', '-p', `:3:${file}`]).stdout);
  const r = ctx.run(['merge-file', '-p', '--diff3', ours, base, theirs]);
  fs.writeFileSync(abs, r.stdout);
  for (const f of [ours, base, theirs]) { try { fs.rmSync(f, { force: true }); } catch { /* cleanup */ } }
  return r.code; // >0 = remaining conflicts, output still written
}
