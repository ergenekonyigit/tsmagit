// M2 · Inspecting — Visiting Files and Blobs ([MAP:visit]): internal blob
// pager, blob-previous/next, side-aware RET from diffs, worktree $EDITOR
// variant, general-purpose find-file.
import { describe, it, expect, beforeAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m2visit-${name}-`));
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Tester');
  return root;
}
function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

describe('blob pager', () => {
  let root: string;
  let app: TuiApp;

  beforeAll(async () => {
    root = makeRepo('pager');
    fs.writeFileSync(path.join(root, 'f.txt'), 'v1 line\n');
    g(root, 'add .');
    g(root, 'commit -q -m c1');
    fs.writeFileSync(path.join(root, 'f.txt'), 'v1 line\nv2 line\n');
    g(root, 'add .');
    g(root, 'commit -q -m c2');
    app = new TuiApp(root);
    await app.refresh();
  });

  it('find-file opens a locked REV:FILE view with content', async () => {
    const appAny = app as unknown as { pickRef: () => Promise<string>; pickFrom: (items: string[], p: string) => Promise<string> };
    appAny.pickRef = async () => 'HEAD';
    appAny.pickFrom = async (_items, _p) => 'f.txt';
    await app.execCommand('find-file', []);
    expect(app.buffer.mode.name).toBe('blob');
    expect(app.buffer.renderText()).toContain('v2 line');
    expect(app.buffer.name).toMatch(/\*magit-blob: /);
    expect(app.buffer.meta.locked).toBe(true);
  });

  it('p navigates to the previous blob; n returns forward', async () => {
    const head = execSync('git rev-parse HEAD', { cwd: root }).toString().trim();
    app.openBlob(head, 'f.txt');
    expect(app.buffer.meta.rev).toBe(head);
    app.handleKey('p');
    await new Promise(r => setTimeout(r, 40));
    expect(app.buffer.renderText()).toContain('v1 line');
    expect(app.buffer.renderText()).not.toContain('v2 line');
    expect(app.statusMessage).toContain('Previous blob');
    app.handleKey('n');
    await new Promise(r => setTimeout(r, 40));
    expect(app.buffer.renderText()).toContain('v2 line');
  });
});

describe('side-aware visit from a diff', () => {
  let root: string;
  let app: TuiApp;
  let c2: string;

  beforeAll(async () => {
    root = makeRepo('sidevisit');
    fs.writeFileSync(path.join(root, 'code.txt'), 'alpha\nbeta\ngamma\n');
    g(root, 'add .');
    g(root, 'commit -q -m c1');
    fs.writeFileSync(path.join(root, 'code.txt'), 'ALPHA2\nbeta\ngamma\ndelta-new\n');
    g(root, 'add .');
    g(root, 'commit -q -m c2');
    c2 = execSync('git rev-parse HEAD', { cwd: root }).toString().trim();
    app = new TuiApp(root);
    await app.refresh();
    await app.showDiff('commit', [`${c2}^..${c2}`], {
      revs: [`${c2}^`, c2],
      range: `${c2}^..${c2}`,
      title: 'Diff c2',
    });
  });

  function cursorOnLine(needle: string): void {
    const idx = app.buffer.rows.findIndex(r => r.section.type === 'hunk' && r.text.includes(needle));
    expect(idx).toBeGreaterThanOrEqual(0);
    app.buffer.cursor = idx;
  }

  it('removed line visits the old/left blob containing that line', async () => {
    cursorOnLine('-alpha');
    const opened: Array<{ rev: string; file: string; line?: number }> = [];
    (app as unknown as { openBlob: (r: string, f: string, l?: number) => void }).openBlob =
      (rev, file, line) => opened.push({ rev, file, line });
    await app.visitFileAtPoint(false);
    expect(opened[0]).toBeDefined();
    expect(opened[0]!.rev.startsWith(`${c2}^`)).toBe(true);
    expect(opened[0]!.file).toBe('code.txt');
    expect(opened[0]!.line).toBe(1); // alpha is line 1 in the old blob
  });

  it('added line visits the new/right blob at the mapped position', async () => {
    cursorOnLine('+delta-new');
    const opened: Array<{ rev: string; file: string; line?: number }> = [];
    (app as unknown as { openBlob: (r: string, f: string, l?: number) => void }).openBlob =
      (rev, file, line) => opened.push({ rev, file, line });
    await app.visitFileAtPoint(false);
    expect(opened[0]!.line).toBe(4); // delta-new lands on line 4 of the new blob
  });

  it('M-RET variant targets the worktree edit path', async () => {
    cursorOnLine('+delta-new');
    const edited: Array<{ file: string; line?: number }> = [];
    (app as unknown as { editWorktreeFile: (f: string, l?: number) => Promise<void> }).editWorktreeFile =
      async (file, line) => { edited.push({ file, line }); };
    await app.visitFileAtPoint(true);
    expect(edited[0]).toEqual({ file: 'code.txt', line: 4 });
  });

  it('RET on an unstaged hunk edits the worktree file', async () => {
    fs.appendFileSync(path.join(root, 'code.txt'), 'uncommitted\n');
    await app.refresh();
    // make the status view the current buffer again
    app.views.raise(app.views.status);
    const idx = app.views.status.rows.findIndex(r =>
      r.section.type === 'hunk' && r.text.includes('+uncommitted'));
    expect(idx).toBeGreaterThanOrEqual(0);
    app.views.status.cursor = idx;
    const edited: string[] = [];
    (app as unknown as { editWorktreeFile: (f: string, l?: number) => Promise<void> }).editWorktreeFile =
      async (file) => { edited.push(file); };
    await app.visitAtPoint();
    expect(edited).toEqual(['code.txt']);
  });
});
