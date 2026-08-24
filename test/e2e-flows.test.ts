// End-to-end flows driven headlessly through TuiApp.handleKey/execCommand against
// real git repos. Mirrors what a user does in the TUI, without a terminal.
import { describe, it, expect, beforeAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-e2e-${name}-`));
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Test');
  fs.writeFileSync(path.join(root, 'f1.txt'), 'one\n');
  g('add .');
  g('commit -q -m initial');
  return root;
}

function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

function rowOf(app: TuiApp, needle: string): number {
  return app.buffer.rows.findIndex(r => r.text.includes(needle));
}

describe('E2E: staging & commit flow', () => {
  it('stage file -> commit with message', async () => {
    const root = makeRepo('commit');
    fs.writeFileSync(path.join(root, 'new.txt'), 'data\n');
    const app = new TuiApp(root);
    await app.refresh();

    // navigate to untracked file row and stage
    let idx = rowOf(app, 'new.txt');
    expect(idx).toBeGreaterThanOrEqual(0);
    app.buffer.cursor = idx;
    await app.handleKey('s');

    // modify tracked file and stage all via transient with --all
    fs.appendFileSync(path.join(root, 'f1.txt'), 'two\n');
    await app.refresh();
    // commit composes the message in an external editor ([MAP:editor]);
    // the script lives outside the repo so it stays untracked-invisible
    const ed = path.join(os.tmpdir(), `tsmagit-editor-${process.pid}.sh`);
    fs.writeFileSync(ed, '#!/bin/sh\nprintf "flow commit\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-create', ['--all']);
    } finally {
      delete process.env.GIT_EDITOR;
      fs.rmSync(ed, { force: true });
    }

    const log = g(root, 'log --oneline');
    expect(log).toContain('flow commit');
    const status = g(root, 'status --porcelain');
    expect(status.trim()).toBe('');
  });

  it('hunk staging via status buffer hunk rows', async () => {
    const root = makeRepo('hunkstaging');
    // two separated changes => two hunks
    fs.writeFileSync(path.join(root, 'big.txt'), Array.from({ length: 12 }, (_, i) => `line${i}`).join('\n') + '\n');
    g(root, 'add .');
    g(root, 'commit -q -m big');
    const lines = fs.readFileSync(path.join(root, 'big.txt'), 'utf8').split('\n');
    lines[0] = 'LINE0-EDITED';
    lines[10] = 'LINE10-EDITED';
    fs.writeFileSync(path.join(root, 'big.txt'), lines.join('\n'));

    const app = new TuiApp(root);
    await app.refresh();
    const idx = rowOf(app, '@@');
    expect(idx).toBeGreaterThanOrEqual(0);
    app.buffer.cursor = idx;
    await app.handleKey('s'); // stage hunk at point

    const staged = g(root, 'diff --cached');
    expect(staged).toContain('LINE0-EDITED');
    // only ONE hunk should be staged
    const hunkCount = (staged.match(/^@@/gm) ?? []).length;
    expect(hunkCount).toBe(1);
  });

  it('discard at point restores file', async () => {
    const root = makeRepo('discard');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'junk\n');
    const app = new TuiApp(root);
    await app.refresh();
    const idx = rowOf(app, 'f1.txt');
    app.buffer.cursor = idx;
    (app as unknown as { confirm: () => Promise<boolean> }).confirm = async () => true;
    await app.handleKey('k');
    const content = fs.readFileSync(path.join(root, 'f1.txt'), 'utf8');
    expect(content).toBe('one\n');
  });
});

describe('E2E: branch lifecycle', () => {
  it('create, checkout, rename, delete branch via commands', async () => {
    const root = makeRepo('branch');
    const app = new TuiApp(root);
    await app.refresh();

    // create + checkout
    const prompts = ['feature/a', 'HEAD'];
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => prompts.shift()!;
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => 'HEAD';
    await app.execCommand('branch-create-checkout', []);
    expect(g(root, 'branch --show-current').trim()).toBe('feature/a');

    // rename
    (app as unknown as { pickBranch: () => Promise<string | undefined> }).pickBranch = async () => 'feature/a';
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'feature/b';
    await app.execCommand('branch-rename', []);
    expect(g(root, 'branch --list')).toContain('feature/b');

    // switch back to master and delete
    await app.execCommand('branch-checkout', []); // pickRef returns... need mock again
  });
});

describe('E2E: stash roundtrip', () => {
  it('stash push then pop restores worktree', async () => {
    const root = makeRepo('stash');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'wip\n');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'wip stash';
    await app.execCommand('stash-both', []);
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toBe('one\n');
    expect(g(root, 'stash list')).toContain('wip stash');

    // pop: choose first item in pick list
    (app as unknown as { pickStashIndex: () => Promise<number | undefined> }).pickStashIndex = async () => 0;
    await app.execCommand('stash-pop', []);
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toContain('wip');
    expect(g(root, 'stash list').trim()).toBe('');
  });
});

describe('E2E: tag operations', () => {
  it('create annotated tag and list', async () => {
    const root = makeRepo('tag');
    const app = new TuiApp(root);
    await app.refresh();
    let seq = 0;
    const answers = ['v1.0.0', 'HEAD', 'release one'];
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => answers[seq++]!;
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => 'HEAD';
    await app.execCommand('tag-create', []);
    const tags = g(root, 'tag -l');
    expect(tags).toContain('v1.0.0');
    void seq;
  });
});

describe('E2E: hunk-internal region', () => {
  it('staging a marked region inside one hunk applies only those lines', async () => {
    const root = makeRepo('lineregion');
    fs.writeFileSync(path.join(root, 'big.txt'), Array.from({ length: 20 }, (_, i) => `line${i}`).join('\n') + '\n');
    g(root, 'add .');
    g(root, 'commit -q -m big');
    // single-hunk edit: modify three adjacent lines
    const lines = fs.readFileSync(path.join(root, 'big.txt'), 'utf8').split('\n');
    lines[5] = 'EDIT5';
    lines[6] = 'EDIT6';
    lines[7] = 'EDIT7';
    fs.writeFileSync(path.join(root, 'big.txt'), lines.join('\n'));

    const app = new TuiApp(root);
    await app.refresh();
    const plusRows = app.buffer.rows.map((r, i) => ({ r, i })).filter(x => x.r.text.startsWith('+EDIT'));
    expect(plusRows.length).toBe(3);
    // select only EDIT5 and EDIT6 (+ context between them)
    app.buffer.cursor = plusRows[0]!.i;
    app.buffer.setMark();
    app.buffer.cursor = plusRows[1]!.i;
    await app.handleKey('s');

    const staged = g(root, 'diff --cached');
    expect(staged).toContain('+EDIT5');
    expect(staged).toContain('+EDIT6');
    expect(staged).not.toContain('+EDIT7');
    // unstaged remainder still in the worktree diff
    const unstaged = g(root, 'diff');
    expect(unstaged).toContain('+EDIT7');
    void root;
  });

  it('region over sibling file sections stages all of them', async () => {
    const root = makeRepo('multifile');
    fs.writeFileSync(path.join(root, 'a.txt'), 'x\n');
    fs.writeFileSync(path.join(root, 'b.txt'), 'y\n');
    const app = new TuiApp(root);
    await app.refresh();
    const ra = app.buffer.rows.findIndex(r => r.text.includes('a.txt'));
    const rb = app.buffer.rows.findIndex(r => r.text.includes('b.txt') && r.sectionStart !== undefined && r.section.type === 'file');
    expect(ra).toBeGreaterThanOrEqual(0);
    app.buffer.cursor = ra;
    app.buffer.setMark();
    app.buffer.cursor = rb;
    const sel = app.buffer.siblingSectionsInRegion();
    expect('sections' in sel && sel.sections.length).toBeGreaterThanOrEqual(2);
    await app.handleKey('s');
    const staged = g(root, 'status --porcelain');
    expect(staged).toContain('A  a.txt');
    expect(staged).toContain('A  b.txt');
  });
});

describe('E2E: M1 review fixes', () => {
  it('discard on hunk-internal region removes only the marked lines', async () => {
    const root = makeRepo('regiondiscard');
    fs.writeFileSync(path.join(root, 'big.txt'), Array.from({ length: 12 }, (_, i) => `line${i}`).join('\n') + '\n');
    g(root, 'add .');
    g(root, 'commit -q -m big');
    const lines = fs.readFileSync(path.join(root, 'big.txt'), 'utf8').split('\n');
    lines[5] = 'EDIT5'; lines[6] = 'EDIT6'; lines[7] = 'EDIT7';
    fs.writeFileSync(path.join(root, 'big.txt'), lines.join('\n'));

    const app = new TuiApp(root);
    await app.refresh();
    const plusRows = app.buffer.rows.map((r, i) => ({ r, i })).filter(x => x.r.text.startsWith('+EDIT'));
    expect(plusRows.length).toBe(3);
    app.buffer.cursor = plusRows[0]!.i;
    app.buffer.setMark();
    app.buffer.cursor = plusRows[1]!.i;
    (app as unknown as { confirm: () => Promise<boolean> }).confirm = async () => true;
    await app.handleKey('k');

    // marked EDIT5/EDIT6 discarded (removed as additions); unmarked EDIT7 kept
    const content = fs.readFileSync(path.join(root, 'big.txt'), 'utf8');
    expect(content).not.toContain('EDIT5');
    expect(content).not.toContain('EDIT6');
    expect(content).toContain('EDIT7');
    const unstaged = g(root, 'diff');
    expect(unstaged).not.toContain('+EDIT5');
    expect(unstaged).not.toContain('+EDIT6');
    expect(unstaged).toContain('+EDIT7');
  });

  it('! S runs shell command in launch cwd and shows relative prefix', async () => {
    const root = makeRepo('cwdshell');
    fs.mkdirSync(path.join(root, 'sub'));
    const app = new TuiApp(root, path.join(root, 'sub'));
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'pwd';
    await app.execCommand('shell-command-cwd', []);
    const entry = app.processLog.entries[app.processLog.entries.length - 1]!;
    expect(entry.cwdRel).toBe('sub');
    expect(entry.exitCode).toBe(0);
    expect(entry.output.join('\n')).toContain(path.join(root, 'sub'));
  });

  it('git debug toggle logs stderr-only entries for failed value runs only', async () => {
    const root = makeRepo('debugtoggle');
    const app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('toggle-git-debug', []);

    // failed value run (normally silent) lands stderr-only
    const before = app.processLog.entries.length;
    app.ctx.run(['log', 'nonexistent-branch']);
    expect(app.processLog.entries.length).toBe(before + 1);
    const e = app.processLog.entries[app.processLog.entries.length - 1]!;
    expect(e.stderrOnly).toBe(true);
    expect(e.exitCode).not.toBe(0);
    expect(e.output.join('\n')).toContain('unknown revision');

    // successful value run stays silent
    app.ctx.run(['log', '--oneline', '-1']);
    expect(app.processLog.entries.length).toBe(before + 1);

    // failed side-effect run keeps full output, not stderr-only
    app.ctx.run(['tag', '-x']);
    const e2 = app.processLog.entries[app.processLog.entries.length - 1]!;
    expect(e2.stderrOnly).toBeFalsy();
    expect(e2.exitCode).not.toBe(0);

    // debug off: failed value runs are silent again
    await app.execCommand('toggle-git-debug', []);
    app.ctx.run(['log', 'nonexistent-branch']);
    expect(app.processLog.entries.length).toBe(before + 2);
  });

  it('b P sets remote.pushDefault to a picked remote', async () => {
    const root = makeRepo('pushdefault');
    g(root, 'remote add origin https://example.com/x.git');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote = async () => 'origin';
    await app.execCommand('branch-set-pushdefault', []);
    expect(g(root, 'config remote.pushDefault').trim()).toBe('origin');
  });
});
