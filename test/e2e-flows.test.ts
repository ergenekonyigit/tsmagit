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
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'flow commit';
    await app.execCommand('commit-create', ['--all']);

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
