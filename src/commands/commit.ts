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

/** Instant fixup: create fixup commit then autosquash-rebase onto its parent. */
export async function instantFixup(repoRoot: string, targetHash: string): Promise<void> {
  await runCommit(repoRoot, undefined, { fixup: targetHash });
  const parent = `${targetHash}^`;
  await autosquashRebase(repoRoot, parent);
}

/** Instant squash. */
export async function instantSquash(repoRoot: string, targetHash: string): Promise<void> {
  await runCommit(repoRoot, undefined, { squash: targetHash });
  const parent = `${targetHash}^`;
  await autosquashRebase(repoRoot, parent);
}

export async function autosquashRebaseAt(repoRoot: string, ontoRef: string): Promise<void> {
  // non-interactive autosquash: sequence editor = true keeps todo as generated
  try {
    await gitRun(repoRoot, ['-c', 'core.editor=true', '-c', 'GIT_SEQUENCE_EDITOR=true', 'rebase', '-i', '--autosquash', '--autostash', ontoRef]);
  } catch (e) {
    // fall back to plain call through env
    const orig = process.env.GIT_SEQUENCE_EDITOR;
    process.env.GIT_SEQUENCE_EDITOR = 'true';
    try { await gitRun(repoRoot, ['rebase', '-i', '--autosquash', '--autostash', ontoRef]); }
    finally { if (orig === undefined) delete process.env.GIT_SEQUENCE_EDITOR; else process.env.GIT_SEQUENCE_EDITOR = orig; }
  }
}

export async function autosquashRebase(repoRoot: string, ontoRef: string): Promise<void> {
  return autosquashRebaseAt(repoRoot, ontoRef);
}
