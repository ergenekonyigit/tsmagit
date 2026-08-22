// Ports of edamagit staging/stashing/branching/remoting/pushing/pulling/fetching commands
import { gitRun } from '../git/runner';
import { MagitChange, ChangeStatus } from '../git/models';
import * as path from 'path';

// ---- Staging (stagingCommands.ts) ----
export async function stage(repoRoot: string, change: MagitChange): Promise<void> {
  if (change.status === ChangeStatus.Untracked) {
    await gitRun(repoRoot, ['add', '--intent-to-add', '--', change.file]);
  }
  await gitRun(repoRoot, ['add', '--all', '--', change.file]);
}

export async function stageAll(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['add', '-A', '.']);
}

export async function unstage(repoRoot: string, change: MagitChange): Promise<void> {
  await gitRun(repoRoot, ['reset', 'HEAD', '--', change.file]);
}

export async function unstageAll(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['reset', 'HEAD']);
}

export async function discard(repoRoot: string, change: MagitChange): Promise<void> {
  if (change.status === ChangeStatus.Untracked) {
    const fs = await import('fs');
    fs.rmSync(path.join(repoRoot, change.file), { recursive: true, force: true });
    return;
  }
  if (change.status === ChangeStatus.Unmerged) {
    await gitRun(repoRoot, ['checkout', '--merge', '--', change.file]);
    return;
  }
  await gitRun(repoRoot, ['checkout', '--', change.file]);
}

export async function discardAll(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['reset', '--hard']);
}

export async function resolveFileWithMergetool(repoRoot: string, file: string): Promise<void> {
  await gitRun(repoRoot, ['mergetool', '--', file]);
}

// ---- Stashing (stashingCommands.ts) ----
export async function stash(repoRoot: string, message?: string, includeUntracked = false): Promise<void> {
  const args = ['stash', 'push'];
  if (includeUntracked) args.push('-u');
  if (message) { args.push('-m', message); }
  else if (message === undefined) args.push('-m', new Date().toISOString());
  await gitRun(repoRoot, args);
}
export async function stashIndex(repoRoot: string, message: string): Promise<void> {
  await gitRun(repoRoot, ['stash', 'push', '--keep-index', '-m', message]);
}
export async function stashPop(repoRoot: string, index: number): Promise<void> {
  await gitRun(repoRoot, ['stash', 'pop', `stash@{${index}}`]);
}
export async function stashApply(repoRoot: string, index: number): Promise<void> {
  await gitRun(repoRoot, ['stash', 'apply', `stash@{${index}}`]);
}
export async function stashDrop(repoRoot: string, index: number): Promise<void> {
  await gitRun(repoRoot, ['stash', 'drop', `stash@{${index}}`]);
}
export async function stashBranch(repoRoot: string, branch: string, index: number): Promise<void> {
  await gitRun(repoRoot, ['stash', 'branch', branch, `stash@{${index}}`]);
}

// ---- Branching (branchingCommands.ts) ----
export async function checkoutBranch(repoRoot: string, name: string): Promise<void> {
  await gitRun(repoRoot, ['checkout', name]);
}
export async function createBranch(repoRoot: string, name: string, from = 'HEAD'): Promise<void> {
  await gitRun(repoRoot, ['branch', name, from]);
}
export async function createAndCheckoutBranch(repoRoot: string, name: string, from = 'HEAD'): Promise<void> {
  await gitRun(repoRoot, ['checkout', '-b', name, from]);
}
export async function deleteBranch(repoRoot: string, name: string, force = false): Promise<void> {
  try {
    await gitRun(repoRoot, ['branch', force ? '-D' : '-d', name]);
  } catch (e) {
    // offer force via caller
    throw e;
  }
}
export async function renameBranch(repoRoot: string, oldName: string, newName: string): Promise<void> {
  await gitRun(repoRoot, ['branch', '-m', oldName, newName]);
}

// ---- Merging (mergingCommands.ts) ----
export async function mergeBranch(repoRoot: string, ref: string, noFastForward = false, squash = false): Promise<void> {
  const args = ['merge'];
  if (noFastForward) args.push('--no-ff');
  if (squash) args.push('--squash');
  args.push(ref);
  await gitRun(repoRoot, args);
}
export async function mergeAbort(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['merge', '--abort']);
}

// ---- Rebasing (rebasingCommands.ts) ----
export async function rebaseBranch(repoRoot: string, ontoRef: string, interactive = false): Promise<void> {
  const args = ['rebase'];
  if (interactive) args.push('-i');
  args.push(ontoRef);
  await gitRun(repoRoot, args);
}
export async function rebaseContinue(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['rebase', '--continue']);
}
export async function rebaseSkip(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['rebase', '--skip']);
}
export async function rebaseAbort(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['rebase', '--abort']);
}
export async function autosquashRebase(repoRoot: string, ontoRef: string): Promise<void> {
  await gitRun(repoRoot, ['-c', 'core.editor=true', 'rebase', '-i', '--autosquash', ontoRef]);
}

// ---- Cherry-picking / reverting ----
export async function cherryPick(repoRoot: string, ref: string, noCommit = false): Promise<void> {
  const args = ['cherry-pick'];
  if (noCommit) args.push('-n');
  args.push(ref);
  await gitRun(repoRoot, args);
}
export async function cherryPickAbort(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['cherry-pick', '--abort']);
}
export async function revertCommit(repoRoot: string, ref: string, noCommit = false): Promise<void> {
  const args = ['revert'];
  if (noCommit) args.push('-n');
  args.push(ref);
  await gitRun(repoRoot, args);
}
export async function revertContinue(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['revert', '--continue']);
}
export async function revertAbort(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['revert', '--abort']);
}

// ---- Resetting (resettingCommands.ts) ----
export async function resetMixed(repoRoot: string, ref: string): Promise<void> {
  await gitRun(repoRoot, ['reset', ref]);
}
export async function resetSoft(repoRoot: string, ref: string): Promise<void> {
  await gitRun(repoRoot, ['reset', '--soft', ref]);
}
export async function resetHard(repoRoot: string, ref: string): Promise<void> {
  await gitRun(repoRoot, ['reset', '--hard', ref]);
}
export async function resetIndex(repoRoot: string, ref: string): Promise<void> {
  await gitRun(repoRoot, ['reset', ref, '--']);
}

// ---- Applying (applyAtPointCommands / magit-apply) ----
export async function applyHunkOrRegion(repoRoot: string, patchText: string, reverse = false, cached = false): Promise<void> {
  const args = ['apply'];
  if (reverse) args.push('-R');
  if (cached) args.push('--cached');
  args.push('-');
  await gitRun(repoRoot, args, patchText);
}
export async function reverseHunkAtPoint(repoRoot: string, patch: string): Promise<void> {
  await applyHunkOrRegion(repoRoot, patch, true, false);
}
export async function stageHunk(repoRoot: string, patch: string): Promise<void> {
  await applyHunkOrRegion(repoRoot, patch, false, true);
}
export async function unstageHunk(repoRoot: string, patch: string): Promise<void> {
  await applyHunkOrRegion(repoRoot, patch, true, true);
}

// ---- Remotes (remotingCommands.ts) ----
export async function remoteAdd(repoRoot: string, name: string, url: string): Promise<void> {
  await gitRun(repoRoot, ['remote', 'add', name, url]);
}
export async function remoteRemove(repoRoot: string, name: string): Promise<void> {
  await gitRun(repoRoot, ['remote', 'remove', name]);
}
export async function remoteRename(repoRoot: string, oldN: string, newN: string): Promise<void> {
  await gitRun(repoRoot, ['remote', 'rename', oldN, newN]);
}
export async function remoteSetUrl(repoRoot: string, name: string, url: string, push = false): Promise<void> {
  await gitRun(repoRoot, ['remote', 'set-url', push ? '--push' : '', name, url].filter(Boolean));
}

// ---- Fetch/Pull/Push ----
export async function fetchAll(repoRoot: string): Promise<void> {
  await gitRun(repoRoot, ['fetch', '--all']);
}
export async function fetchRemote(repoRoot: string, remote: string): Promise<void> {
  await gitRun(repoRoot, ['fetch', remote]);
}
export async function pull(repoRoot: string, rebase = false): Promise<void> {
  await gitRun(repoRoot, ['pull', rebase ? '-r' : '']);
}
export async function push(repoRoot: string, remote?: string, branch?: string, setUpstream = false, force = false): Promise<void> {
  const args = ['push'];
  if (force) args.push('--force-with-lease');
  if (setUpstream) args.push('-u');
  if (remote) args.push(remote);
  if (branch) args.push(branch);
  await gitRun(repoRoot, args);
}
