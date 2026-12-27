import * as fs from 'fs';
import * as path from 'path';
import { GitContext } from '../commands/context';

/**
 * Resolve a path owned by Git's metadata layout.  `--git-path` is important
 * here: in a linked worktree the path is under `.git/worktrees/<name>`, and
 * in a submodule the git directory is not below the worktree root.
 */
export function gitMetadataPath(ctx: GitContext, name: string): string | undefined {
  const result = ctx.run(['rev-parse', '--git-path', name]);
  if (result.code !== 0 || !result.stdout.trim()) return undefined;
  return path.resolve(ctx.repoRoot, result.stdout.trim());
}

/** Resolve the common repository metadata directory, when Git exposes it. */
export function commonGitDir(ctx: GitContext): string | undefined {
  const result = ctx.run(['rev-parse', '--git-common-dir']);
  if (result.code !== 0 || !result.stdout.trim()) return undefined;
  return path.resolve(ctx.repoRoot, result.stdout.trim());
}

/**
 * Reserve a unique temporary index path in Git's metadata directory.
 * Existing files are never removed or overwritten.  The returned cleanup is
 * idempotent so callers can safely use it from every finally path.
 */
export function createTemporaryMetadataFile(ctx: GitContext, prefix: string): { path: string; cleanup: () => void } | undefined {
  const metadata = gitMetadataPath(ctx, 'index');
  if (!metadata) return undefined;
  const dir = path.dirname(metadata);
  for (let n = 0; n < 100; n++) {
    const suffix = n === 0 ? '' : `-${n}`;
    const candidate = path.join(dir, `${prefix}${suffix}`);
    try {
      const fd = fs.openSync(candidate, 'wx');
      fs.closeSync(fd);
      let cleaned = false;
      return {
        path: candidate,
        cleanup: () => {
          if (cleaned) return;
          cleaned = true;
          try { fs.rmSync(candidate, { force: true }); } catch { /* best effort */ }
        },
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') return undefined;
    }
  }
  return undefined;
}

export const createTemporaryIndex = createTemporaryMetadataFile;

export function metadataExists(ctx: GitContext, name: string): boolean {
  const resolved = gitMetadataPath(ctx, name);
  return resolved !== undefined && fs.existsSync(resolved);
}
