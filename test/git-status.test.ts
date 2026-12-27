import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestRepo, TestRepo } from './helpers/repo';
import { gitRun } from '../src/git/runner';
import { internalMagitStatus, parsePorcelainV2 } from '../src/git/status';

describe('git layer against real repo', () => {
  let repo: TestRepo;

  beforeAll(() => {
    repo = makeTestRepo('status');
    repo.write('a.txt', 'hello\nworld\n');
    repo.write('src/b.ts', 'export const b = 1;\n');
    repo.git(['add', '.']);
    repo.git(['commit', '-q', '-m', 'initial commit']);
    // working tree change
    repo.append('a.txt', 'more line\n');
    // staged change
    repo.write('src/b.ts', 'export const b = 2;\n');
    repo.git(['add', 'src/b.ts']);
    // untracked
    repo.write('notes.md', 'untracked\n');
  });

  it('runner executes git and captures output', async () => {
    const r = await gitRun(repo.root, ['rev-parse', '--is-inside-work-tree']);
    expect(r.stdout.trim()).toBe('true');
  });

  it('runner throws GitError on failure with stderr', async () => {
    await expect(gitRun(repo.root, ['cat-file', '-e', 'deadbeef'])).rejects.toThrow(/failed/);
  });

  it('parses NUL-framed ordinary, rename, unmerged and untracked paths', () => {
    const ordinary = '1 .M N... 100644 100644 100644 abc abc folder/line\nname.txt';
    const rename = '2 R. N... 100644 100644 100644 abc abc R100 renamed file.txt';
    const unmerged = 'u UU N... 100644 100644 100644 100644 abc abc abc conflict file.txt';
    const parsed = parsePorcelainV2([
      '# branch.head main', ordinary, rename, 'old file\nname.txt', unmerged, '? untracked file.txt',
    ].join('\0') + '\0');
    expect(parsed.headers).toEqual(['# branch.head main']);
    expect(parsed.changes).toEqual([
      { xy: '.M', file: 'folder/line\nname.txt' },
      { xy: 'R.', file: 'renamed file.txt', oldFile: 'old file\nname.txt' },
      { xy: 'UU', file: 'conflict file.txt' },
    ]);
    expect(parsed.untracked).toEqual(['untracked file.txt']);
  });

  it('status parses branch, staged/unstaged/untracked changes', async () => {
    const st = await internalMagitStatus(repo.root);
    expect(st.detached).toBe(false);
    expect(st.HEAD?.name).toBeDefined();
    const wt = st.workingTreeChanges.map(c => c.file).sort();
    const idx = st.indexChanges.map(c => c.file).sort();
    const untracked = st.untrackedFiles.map(c => c.file).sort();
    expect(wt).toEqual(['a.txt']);
    expect(idx).toEqual(['src/b.ts']);
    expect(untracked).toEqual(['notes.md']);
  });

  it('status includes diffs for changed files', async () => {
    const st = await internalMagitStatus(repo.root);
    const wtA = st.workingTreeChanges.find(c => c.file === 'a.txt')!;
    expect(wtA.diff).toContain('+more line');
  });

  it('keeps special rename paths through status and staged diff lookup', async () => {
    const special = makeTestRepo('status-special-paths');
    const oldFile = 'old \t"\\\nç.txt';
    const newFile = 'new \t"\\\nç.txt';
    special.write(oldFile, 'before\nstable\n');
    special.git(['add', '--', oldFile]);
    special.git(['commit', '-q', '-m', 'special path']);
    special.git(['mv', '--', oldFile, newFile]);
    special.write(newFile, 'before\nstable\nafter\n');
    special.git(['add', '--', newFile]);

    const st = await internalMagitStatus(special.root);
    const renamed = st.indexChanges.find(change => change.status === 'R');
    expect(renamed?.file).toBe(newFile);
    expect(renamed?.oldFile).toBe(oldFile);
    expect(renamed?.diff).toContain('after');
  });

  it('log returns commits newest first', async () => {
    const st = await internalMagitStatus(repo.root);
    expect(st.log.length).toBeGreaterThanOrEqual(1);
    expect(st.log[0]!.message).toBe('initial commit');
  });

  it('ahead/behind works after upstream setup', async () => {
    // create a second branch as fake upstream
    repo.git(['branch', 'upstream-mirror']);
    repo.git(['config', 'branch.' + (await currentBranch(repo)) + '.merge', 'refs/heads/upstream-mirror']);
    repo.git(['config', 'branch.' + (await currentBranch(repo)) + '.remote', '.']);
    const st = await internalMagitStatus(repo.root);
    expect(st.HEAD?.upstream?.name).toBe('upstream-mirror');
  });
});

async function currentBranch(repo: TestRepo): Promise<string> {
  return repo.git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
}
