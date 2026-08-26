// Sparse-checkout machinery (magit-sparse-checkout.el port). Cone mode is
// MANDATORY like the lisp: --auto-enable errors unless
// core.sparsecheckoutcone (the manual omits this; inventory records it).
import { GitContext } from '../commands/context';

export function enabledP(ctx: GitContext): boolean {
  // `sparse-checkout disable` keeps core.sparsecheckout set to false [git]
  const r = ctx.run(['config', '--bool', 'core.sparsecheckout']);
  return r.code === 0 && r.stdout.trim() === 'true';
}

export function coneP(ctx: GitContext): boolean {
  const r = ctx.run(['config', '--bool', 'core.sparsecheckoutcone']);
  return r.code === 0 && r.stdout.trim() === 'true';
}

/**
 * The shared guard behind set/add ([lisp] magit-sparse-checkout--auto-enable):
 * already-enabled non-cone repos error verbatim; disabled repos get
 * `sparse-checkout init --cone` first.
 */
export function autoEnable(ctx: GitContext, extraArgs: string[] = []): void {
  if (enabledP(ctx)) {
    if (!coneP(ctx)) {
      throw new Error("Magit's sparse checkout functionality requires cone mode");
    }
    return;
  }
  const r = ctx.run(['sparse-checkout', 'init', '--cone', ...extraArgs]);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'sparse-checkout init failed');
}

/** Directories recursively included (cone mode only; else undefined). */
export function includedDirectories(ctx: GitContext): string[] | undefined {
  if (!coneP(ctx)) return undefined;
  const r = ctx.run(['sparse-checkout', 'list']);
  if (r.code !== 0) return [];
  return r.stdout.split('\n').map(s => s.trim().replace(/\/?$/, '/')).filter(s => s !== '/');
}

/** Candidate directories for the readers ([lisp] magit-revision-directories). */
export function revisionDirectories(ctx: GitContext): string[] {
  const r = ctx.run(['ls-tree', '-r', '-d', '--name-only', 'HEAD']);
  if (r.code !== 0) return [];
  return r.stdout.split('\n').map(s => s.trim()).filter(Boolean).sort();
}

/** Candidates for add: not already inside an included directory [lisp]. */
export function addableDirectories(ctx: GitContext): string[] {
  const included = includedDirectories(ctx) ?? [];
  if (included.length === 0) return revisionDirectories(ctx);
  // upstream builds one anchored regexp of the included set
  const re = new RegExp(
    `^(?:${included.map(s => `${escapeRe(s.replace(/\/+$/, ''))}(?:/|$)`).join('|')})`);
  return revisionDirectories(ctx).filter(d => !re.test(d));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Config-facing alias used by the transient env gating. */
export const sparseEnabledP = enabledP;
