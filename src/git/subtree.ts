// Subtree machinery (magit-subtree.el port): thin wrappers around
// `git subtree <subcmd> --prefix=<prefix> [args] [rest]`.
import { GitContext } from '../commands/context';

export type SubtreeAction =
  | 'add' | 'merge' | 'pull'   // import family
  | 'push' | 'split';          // export family

/**
 * Run a subtree action. The prefix is always passed explicitly (the
 * transient's --prefix= suppresses prompting upstream); args are the
 * remaining transient arguments minus the prefix itself.
 */
export function run(
  ctx: GitContext,
  action: SubtreeAction,
  prefix: string,
  args: string[],
  rest: string[],
  cwd?: string,
): { code: number; stderr: string } {
  const r = ctx.run(['subtree', action, `--prefix=${prefix}`, ...args, ...rest], undefined, { cwd });
  return { code: r.code, stderr: r.stderr };
}

/** Transient args minus the prefix (magit-subtree-arguments analog). */
export function actionArgs(args: string[]): string[] {
  return args.filter(a => !a.startsWith('--prefix='));
}

/** Extract the prefix from transient args, if set. */
export function prefixOf(args: string[]): string | undefined {
  const p = args.find(a => a.startsWith('--prefix='));
  return p ? p.slice('--prefix='.length) : undefined;
}
