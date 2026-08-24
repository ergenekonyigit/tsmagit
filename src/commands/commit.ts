// Commit operations. Port of magit-commit.el (async, repoRoot-string style).
import { gitRun } from '../git/runner';

export interface CommitOptions {
  amend?: boolean;
  noEdit?: boolean;
  all?: boolean;
  allowEmpty?: boolean;
  noVerify?: boolean;
  resetAuthor?: boolean;
  signoff?: boolean;
  reword?: boolean;
  message?: string;
  fixup?: string;
  squash?: string;
}

export async function runCommit(repoRoot: string, message: string | undefined, opts: CommitOptions = {}): Promise<void> {
  const args = ['commit'];
  if (opts.amend) args.push('--amend');
  if (opts.noEdit) args.push('--no-edit');
  if (opts.all) args.push('--all');
  if (opts.allowEmpty) args.push('--allow-empty');
  if (opts.noVerify) args.push('--no-verify');
  if (opts.resetAuthor) args.push('--reset-author');
  if (opts.signoff) args.push('-s');
  if (opts.fixup) args.push('--fixup', opts.fixup);
  else if (opts.squash) args.push('--squash', opts.squash);
  else if (message !== undefined && message !== '') args.push('-m', message);
  await gitRun(repoRoot, args);
}

export async function subjectOf(repoRoot: string, hash: string): Promise<string> {
  const { stdout } = await gitRun(repoRoot, ['show', '-s', '--format=%s', hash]);
  return stdout.trim();
}

/** Squash-pick variants ([lisp] magit-commit.el):
 * fixup/squash = --no-edit batch, alter/augment/revise = --edit flows. */
export function squashPickArgs(
  kind: 'fixup' | 'squash' | 'alter' | 'augment' | 'revise',
  target: string,
): string[] {
  switch (kind) {
    case 'fixup': return ['--fixup=' + target];
    case 'squash': return ['--squash=' + target];
    case 'alter': return ['--fixup=amend:' + target];
    case 'augment': return ['--squash=' + target];
    case 'revise': return ['--fixup=reword:' + target];
  }
}

export async function commitFixupMessage(repoRoot: string, hash: string): Promise<string> {
  return `fixup! ${await subjectOf(repoRoot, hash)}`;
}

export async function commitSquashMessage(repoRoot: string, hash: string): Promise<string> {
  return `squash! ${await subjectOf(repoRoot, hash)}`;
}

/** Extend: amend last commit keeping its message. */
export async function extendCommit(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['commit', '--amend', '--no-edit']);
}

/** Amend with editor (git opens $EDITOR itself). */
export async function amendWithEditor(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['commit', '--amend']);
}

/** Reword HEAD via editor or given message. */
export async function rewordCommit(repoRoot: string, message?: string): Promise<void> {
  if (message) await gitRun(repoRoot, ['commit', '--amend', '-m', message]);
  else await gitRun(repoRoot, ['commit', '--amend', '--only']);
}

/** Merge base of target and HEAD ([lisp] texi "rebase --autosquash
 * MERGE-BASE"). For a reachable target the base IS the target; the working
 * autosquash anchor must sit one below it so the target stays inside the
 * replayed todo — otherwise git cannot fold a fixup of the base commit. */
export async function mergeBaseWithHead(repoRoot: string, hash: string): Promise<string> {
  const { stdout } = await gitRun(repoRoot, ['merge-base', hash, 'HEAD']);
  return stdout.trim();
}

function autosquashAnchor(base: string, target: string): string {
  return base === target || base === '' ? `${target}^` : base;
}

/** Instant fixup: create fixup commit then autosquash-rebase onto the
 * merge base with HEAD (sequence editor = true keeps the generated todo). */
export async function instantFixup(repoRoot: string, targetHash: string): Promise<void> {
  const base = await mergeBaseWithHead(repoRoot, targetHash);
  await runCommit(repoRoot, undefined, { fixup: targetHash, noEdit: true });
  await autosquashRebaseAt(repoRoot, autosquashAnchor(base, targetHash), true);
}

/** Instant squash. The final combined message is written in an editor
 * session during the rebase phase ([lisp]); the creation itself runs
 * --no-edit so the "squash!" prefix survives for autosquash. */
export async function instantSquash(repoRoot: string, targetHash: string): Promise<void> {
  const base = await mergeBaseWithHead(repoRoot, targetHash);
  await runCommit(repoRoot, undefined, { squash: targetHash, noEdit: true });
  await autosquashRebaseAt(repoRoot, autosquashAnchor(base, targetHash), false);
}

export async function autosquashRebaseAt(repoRoot: string, ontoRef: string, pinEditor = true): Promise<void> {
  // non-interactive autosquash: the todo (sequence) editor is pinned to
  // `true` so the generated todo survives; for fixups the message editor
  // is pinned too since no message phase happens
  const envArgs = pinEditor ? ['-c', 'core.editor=true', '-c', 'sequence.editor=true'] : ['-c', 'sequence.editor=true'];
  try {
    await gitRun(repoRoot, [...envArgs, 'rebase', '-i', '--autosquash', '--autostash', ontoRef]);
  } catch (e) {
    // fall back to plain call through env
    const orig = process.env.GIT_SEQUENCE_EDITOR;
    process.env.GIT_SEQUENCE_EDITOR = 'true';
    try { await gitRun(repoRoot, ['rebase', '-i', '--autosquash', '--autostash', ontoRef]); }
    finally { if (orig === undefined) delete process.env.GIT_SEQUENCE_EDITOR; else process.env.GIT_SEQUENCE_EDITOR = orig; }
  }
}
