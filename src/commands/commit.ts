// Port of edamagit src/commands/commitCommands.ts
import { gitRun } from '../git/runner';

export interface CommitArgs {
  amend?: boolean;
  noVerify?: boolean;
  all?: boolean;
  allowEmpty?: boolean;
  signoff?: boolean;
  resetAuthor?: boolean;
  reword?: boolean;
  fixup?: string;
  squash?: string;
  date?: string;
}

export async function runCommit(repoRoot: string, message: string | undefined, args: CommitArgs): Promise<void> {
  const argv = ['commit'];
  if (args.amend) argv.push('--amend');
  if (args.noVerify) argv.push('--no-verify');
  if (args.all) argv.push('--all');
  if (args.allowEmpty) argv.push('--allow-empty');
  if (args.signoff) argv.push('--signoff');
  if (args.resetAuthor && args.amend) argv.push('--reset-author');
  if (args.reword && args.amend) argv.push('--no-edit');
  if (args.fixup) { argv.push('--fixup', args.fixup); message = undefined; }
  if (args.squash) { argv.push('--squash', args.squash); message = undefined; }
  if (message !== undefined && message.length) argv.push('-m', message);
  else if (!args.amend || args.fixup === undefined && !message) {
    // open editor via GIT_EDITOR when no message supplied
    if (!message && !args.fixup && !args.squash) argv.push('--edit');
  }
  await gitRun(repoRoot, argv, undefined);
}

export async function commitFixup(repoRoot: string, ref: string): Promise<void> {
  await gitRun(repoRoot, ['commit', '--fixup', ref]);
}
export async function commitSquash(repoRoot: string, ref: string): Promise<void> {
  await gitRun(repoRoot, ['commit', '--squash', ref]);
}
export async function extendCommit(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['commit', '--amend', '--no-edit']);
}
export async function rewordCommit(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['commit', '--amend', '--edit']);
}
