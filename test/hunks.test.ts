// Hunk-level tests: stage/unstage/discard individual hunks via git apply.
import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestRepo, TestRepo } from './helpers/repo';
import { internalMagitStatus } from '../src/git/status';
import { stageHunk, unstageHunk, discardHunk, patchForHunk } from '../src/commands/apply';
import { GitContext } from '../src/commands/context';

describe('hunk-level staging', () => {
  let repo: TestRepo;

  beforeAll(() => {
    repo = makeTestRepo('hunks');
    repo.write('f.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n');
    repo.git(['add', '.']);
    repo.git(['commit', '-q', '-m', 'base']);
    // two separate changes far apart -> two hunks with U3
    repo.write('f.txt', 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\neleven\ntwelve\n');
  });

  it('parses two hunks in one file', async () => {
    const st = await internalMagitStatus(repo.root);
    const change = st.workingTreeChanges.find(c => c.file === 'f.txt')!;
    expect(change.hunks!.length).toBe(2);
  });

  it('stages a single hunk only', async () => {
    const ctx = new GitContext(repo.root);
    const st = await internalMagitStatus(repo.root);
    const change = st.workingTreeChanges.find(c => c.file === 'f.txt')!;
    const first = change.hunks![0]!;
    stageHunk(ctx, patchForHunk(first));
    const after = await internalMagitStatus(repo.root);
    // first hunk now staged, second still unstaged
    expect(after.indexChanges.find(c => c.file === 'f.txt')).toBeDefined();
    expect(after.workingTreeChanges.find(c => c.file === 'f.txt')).toBeDefined();
    const stagedDiff = after.indexChanges.find(c => c.file === 'f.txt')!.diff!;
    expect(stagedDiff).toContain('+ONE');
    expect(stagedDiff).not.toContain('+FIVE');
  });

  it('unstageHunk reverses a staged hunk', async () => {
    const ctx = new GitContext(repo.root);
    const st = await internalMagitStatus(repo.root);
    const staged = st.indexChanges.find(c => c.file === 'f.txt')!;
    const h = staged.hunks![0]!;
    unstageHunk(ctx, patchForHunk(h));
    const after = await internalMagitStatus(repo.root);
    const stagedDiff = after.indexChanges.find(c => c.file === 'f.txt')?.diff ?? '';
    expect(stagedDiff).not.toContain('+ONE');
  });

  it('discardHunk reverts an unstaged hunk', async () => {
    const ctx = new GitContext(repo.root);
    const st = await internalMagitStatus(repo.root);
    const change = st.workingTreeChanges.find(c => c.file === 'f.txt')!;
    const h = change.hunks!.find(x => x.diff.includes('+TEN')) ?? change.hunks![0]!;
    discardHunk(ctx, patchForHunk(h));
    const worktree = require('fs').readFileSync(require('path').join(repo.root, 'f.txt'), 'utf8');
    expect(worktree).toContain('ten'); // ten restored to original
    expect(worktree).toContain('ONE'); // ONE was staged, still in worktree
  });
});
