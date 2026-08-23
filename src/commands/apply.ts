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
  // checkout from index for tracked; remove for untracked
  const st = ctx.run(['status', '--porcelain', '--', file]);
  if (st.stdout.startsWith('??')) {
    fs.rmSync(path.join(ctx.repoRoot, file), { force: true });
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
