// M2 · Inspecting — Diffing family: diff parser, persistent diff buffers,
// dwim decision table (ticket 19), D refresh commands, context keys, and
// stage/unstage/discard inside diff buffers (Commands Available in Diffs).
import { describe, it, expect, beforeAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { parseDiffText, buildDiffSections } from '../src/buffers/diffView';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m2diff-${name}-`));
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Tester');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\nthree\n');
  g('add .');
  g('commit -q -m initial');
  return root;
}
function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

describe('diff text parser', () => {
  it('splits files, statuses and hunks', () => {
    const sample = `diff --git a/one.txt b/one.txt
index 111..222 100644
--- a/one.txt
+++ b/one.txt
@@ -1,2 +1,3 @@
 one
+added
 two
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 333..000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
`;
    const files = parseDiffText(sample);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ file: 'one.txt', status: 'M' });
    expect(files[0]!.hunks).toHaveLength(1);
    expect(files[0]!.hunks[0]!.diff.startsWith('@@')).toBe(true);
    expect(files[1]!.status).toBe('D');
    expect(files[1]!.hunks[0]!.diff).toContain('-bye');
  });

  it('builds sections whose values match the apply-family shapes', () => {
    const files = parseDiffText(`diff --git a/x.txt b/x.txt
--- a/x.txt
+++ b/x.txt
@@ -1 +1,2 @@
 a
+b
`);
    const [rootSec] = buildDiffSections(files, 'unstaged').children;
    const fileSec = rootSec!.children[0]!;
    expect(fileSec.type).toBe('file');
    expect((fileSec.value as { change?: { file: string }; kind?: string })).toMatchObject({ kind: 'unstaged' });
    const hunkSec = fileSec.children[0]!;
    expect(hunkSec.type).toBe('hunk');
    expect((hunkSec.value as { hunk: { file: string } }).hunk.file).toBe('x.txt');
  });
});

describe('persistent diff buffers', () => {
  let root: string;
  let app: TuiApp;

  beforeAll(async () => {
    root = makeRepo('buffers');
    fs.appendFileSync(path.join(root, 'a.txt'), 'four\n');
    app = new TuiApp(root);
    await app.refresh();
  });

  it('diff-unstaged opens a sectioned buffer with meta.args preserved', async () => {
    await app.execCommand('diff-unstaged', []);
    expect(app.buffer.mode.name).toBe('diff');
    expect(app.buffer.meta.diffType).toBe('unstaged');
    expect(app.buffer.rows.some(r => r.section.type === 'hunk')).toBe(true);
    // G refresh rebuilds from stored args
    await app.refreshAll();
    expect(app.buffer.rows.some(r => r.section.type === 'hunk')).toBe(true);
  });

  it('context keys adjust the -U argument', async () => {
    app.handleKey('-');
    await new Promise(r => setTimeout(r, 30));
    expect(app.buffer.meta.context).toBe(2);
    const args = (app as unknown as { diffGitArgs(b: unknown): string[] }).diffGitArgs(app.buffer);
    expect(args.join(' ')).toContain('-U 2');
    app.handleKey('0');
    await new Promise(r => setTimeout(r, 30));
    expect(app.buffer.meta.context).toBe(3);
  });

  it('D t toggles word-level hunk refinement', async () => {
    // mid-line edit so word-diff emits inline markers
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\nTWO!\nthree\nfour\n');
    g(root, 'add .');
    await app.execCommand('diff-staged', []);
    expect(app.buffer.meta.refineHunk ?? false).toBe(false);
    await app.execCommand('toggle-refine-hunk', []);
    expect(app.buffer.meta.refineHunk).toBe(true);
    const rendered = app.buffer.renderText();
    expect(rendered).toMatch(/\{\+|\[-/);
    await app.execCommand('toggle-refine-hunk', []); // back off for next tests
  });

  it('stage/unstage work on hunks inside the staged diff buffer', async () => {
    g(root, 'reset -q');
    g(root, 'checkout -q -- .'); // drop leftover worktree edits from earlier tests
    fs.writeFileSync(path.join(root, 'w.txt'), 'wip\n');
    g(root, 'add .');
    await app.execCommand('diff-staged', []);
    const target = app.buffer.rows.findIndex(r => r.sectionStart && r.section.type === 'file' && r.text.includes('w.txt'));
    expect(target).toBeGreaterThanOrEqual(0);
    app.buffer.cursor = target;
    await app.handleKey('u');
    const files = g(root, 'diff --cached --name-only').trim();
    expect(files).toBe('');
  });
});

describe('dwim decision table (ticket 19)', () => {
  let root: string;
  let app: TuiApp;

  beforeAll(async () => {
    root = makeRepo('dwim');
    fs.appendFileSync(path.join(root, 'a.txt'), 'wt\n');
    g(root, 'add .');
    g(root, 'commit -q -m second');
    const app0 = new TuiApp(root);
    await app0.refresh();
    app = app0;
  });

  it('point on Unstaged changes -> unstaged diff', async () => {
    fs.appendFileSync(path.join(root, 'a.txt'), 'dirty\n');
    await app.refresh();
    const idx = app.views.status.rows.findIndex(r => r.section.type === 'unstaged');
    app.views.status.cursor = idx;
    await app.execCommand('diff-dwim', []);
    expect(app.buffer.meta.diffType).toBe('unstaged');
  });

  it('commit at point in a log buffer -> rev^..rev', async () => {
    await app.execCommand('log-head', []);
    const commitRow = app.buffer.rows.find(r => r.sectionStart && r.section.type === 'commit')!;
    expect(commitRow).toBeDefined();
    app.buffer.cursor = app.buffer.rows.indexOf(commitRow);
    await app.execCommand('diff-dwim', []);
    expect(app.buffer.meta.diffType).toBe('commit');
    const hash = (commitRow.value as { hash: string }).hash;
    expect(app.buffer.meta.range).toBe(`${hash}^..${hash}`);
  });

  it('region over commits -> last..first range', async () => {
    await app.execCommand('log-head', []);
    const commits = app.buffer.rows.filter(r => r.sectionStart && r.section.type === 'commit');
    expect(commits.length).toBeGreaterThanOrEqual(2);
    app.buffer.mark = app.buffer.rows.indexOf(commits[commits.length - 1]!);
    app.buffer.cursor = app.buffer.rows.indexOf(commits[0]!);
    await app.execCommand('diff-dwim', []);
    const range = app.buffer.meta.range as string;
    expect(range).toMatch(/^[0-9a-f]{7,40}\.\.[0-9a-f]{7,40}$/);
    const [l] = range.split('..');
    expect(l).toBe((commits[commits.length - 1]!.value as { hash: string }).hash.slice(0, l.length));
  });
});

describe('range surgery commands', () => {
  it('switch-range-type toggles .. vs ...; flip-revs swaps sides', async () => {
    const root = makeRepo('ranges');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'HEAD~1..HEAD';
    await app.execCommand('diff-range', []);
    expect(app.buffer.meta.range).toBe('HEAD~1..HEAD');
    await app.execCommand('switch-range-type', []);
    expect(app.buffer.meta.range).toBe('HEAD~1...HEAD');
    await app.execCommand('flip-revs', []);
    expect(app.buffer.meta.range).toBe('HEAD...HEAD~1');
    expect(app.buffer.meta.revs).toEqual(['HEAD', 'HEAD~1']);
  });
});
