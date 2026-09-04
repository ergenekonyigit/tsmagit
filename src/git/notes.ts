// Notes machinery (magit-notes.el port): ref resolution, merge-state
// detection and the git variables surfaced by the notes transient.
import * as fs from 'fs';
import * as path from 'path';
import { GitContext } from '../commands/context';

/** The effective notes ref: --ref override > core.notesRef > default [lisp]. */
export function notesRef(ctx: GitContext, override?: string): string {
  if (override) return prefixNotesRef(override);
  return prefixNotesRef(ctx.config('core.notesRef') ?? 'refs/notes/commits');
}

/** "refs/notes/x" stays; bare names land under refs/notes/ [lisp]. */
export function prefixNotesRef(ref: string): string {
  return ref.startsWith('refs/') ? ref : `refs/notes/${ref}`;
}

/**
 * True while a notes merge is unresolved: `.git/NOTES_MERGE_WORKTREE`
 * exists and holds at least one non-dot entry ([lisp]
 * magit-notes-merging-p). Drives the transient group swap.
 */
export function mergingP(ctx: GitContext): boolean {
  const gitPath = ctx.run(['rev-parse', '--git-path', 'NOTES_MERGE_WORKTREE']);
  const dir = gitPath.code === 0
    ? path.resolve(ctx.repoRoot, gitPath.stdout.trim())
    : path.join(ctx.repoRoot, '.git', 'NOTES_MERGE_WORKTREE');
  try {
    return fs.readdirSync(dir).some(f => !f.startsWith('.'));
  } catch {
    return false;
  }
}

/** Existing notes refnames (short form, without the refs/notes/ prefix). */
export function listNotesRefnames(ctx: GitContext): string[] {
  const r = ctx.run(['for-each-ref', '--format=%(refname)', '--sort=refname', 'refs/notes']);
  const out: string[] = [];
  for (const line of r.stdout.split('\n').map(s => s.trim()).filter(Boolean)) {
    out.push(line.replace(/^refs\/notes\//, ''));
  }
  return out;
}

function configAll(ctx: GitContext, key: string, globalScope: boolean): string[] {
  const args = globalScope ? ['config', '--get-all', '--global', key] : ['config', '--get-all', key];
  const r = ctx.run(args);
  return r.stdout.split('\n').map(s => s.trim()).filter(Boolean);
}

function setConfigAll(ctx: GitContext, key: string, values: string[], globalScope: boolean): void {
  const g = globalScope ? ['--global'] : [];
  if (values.length === 0) {
    ctx.run(['config', ...g, '--unset-all', key]);
    return;
  }
  ctx.run(['config', ...g, '--replace-all', key, values[0]!]);
  for (const v of values.slice(1)) ctx.run(['config', ...g, '--add', key, v]);
}

/** Read core.notesRef / notes.displayRef for the transient variable infixes. */
export function getVariable(ctx: GitContext, name: string, globalScope: boolean): string[] {
  return configAll(ctx, name, globalScope);
}

/** Save a multi-value git variable; empty input unsets every value. */
export function setVariable(ctx: GitContext, name: string, values: string[], globalScope: boolean): void {
  setConfigAll(ctx, name, values.map(v => prefixNotesRef(v)), globalScope);
}
