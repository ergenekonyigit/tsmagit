// E2E: interactive rebase with scripted editor, worktrees, ignore, notes.
import { describe, it, expect, afterAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

const tempDirs: string[] = [];
function makeRepo(name: string, commits: number): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-x-${name}-`));
  tempDirs.push(root);
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Test');
  for (let i = 1; i <= commits; i++) {
    fs.writeFileSync(path.join(root, `f${i}.txt`), `content ${i}\n`);
    g('add .');
    g(`commit -q -m commit${i}`);
  }
  return root;
}
function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

afterAll(() => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('E2E: interactive rebase (scripted editor)', () => {
  it('reword HEAD via the $EDITOR handoff (commit --amend --only)', async () => {
    const root = makeRepo('reword', 3);
    void path.dirname(root);
    const app = new TuiApp(root);
    await app.refresh();
    const headHash = g(root, 'rev-parse HEAD').trim();
    // reword opens COMMIT_EDITMSG prefilled in the external editor
    const ed = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-')), 'ed.sh');
    fs.writeFileSync(ed, '#!/bin/sh\nprintf "rewritten subject\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-reword', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    expect(g(root, 'log --oneline')).toContain('rewritten subject');
    // same parent, different hash
    expect(g(root, 'rev-parse HEAD').trim()).not.toBe(headHash);
  });

  it('drop a commit via rebase --onto', async () => {
    const root = makeRepo('drop', 4);
    const app = new TuiApp(root);
    await app.refresh();
    const dropHash = execSync('git rev-parse HEAD~1', { cwd: root }).toString().trim();
    await app.run(() => execSync(`git rebase --onto ${dropHash}^ ${dropHash}`, { cwd: root, encoding: 'utf8' }));
    const log = g(root, 'log --oneline');
    expect(log).not.toContain('commit3');
    expect(log).toContain('commit2');
    expect(log).toContain('commit4');
  });
});

describe('E2E: worktree add/list/remove', () => {
  it('creates and removes a linked worktree', async () => {
    const root = makeRepo('wt', 1);
    g(root, 'branch wtbranch'); // separate branch so git allows linking
    const app = new TuiApp(root);
    await app.refresh();
    const wtDir = path.join(path.dirname(root), `wt-b-${Date.now()}`);
    let answers = [wtDir];
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => answers.shift()!;
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => 'wtbranch';
    await app.execCommand('worktree-checkout', []);
    const list = g(root, 'worktree list');
    expect(list).toContain(wtDir);
    (app as unknown as { pickFrom: () => Promise<string | undefined> }).pickFrom = async () => wtDir;
    // M5: delete confirms lisp-style ("Delete worktree "x"? ")
    (app as unknown as { confirm: () => Promise<boolean> }).confirm = async () => true;
    await app.execCommand('worktree-delete', []);
    expect(g(root, 'worktree list')).not.toContain(wtDir);
  });
});

describe('E2E: ignore pattern', () => {
  it('appends to .gitignore and file disappears from untracked', async () => {
    const root = makeRepo('ign', 1);
    fs.writeFileSync(path.join(root, 'secret.key'), 'k\n');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => '*.key';
    await app.execCommand('gitignore-topdir', []);
    await app.refresh();
    expect(app.buffer.rows.map(r => r.text).join('\n')).not.toContain('secret.key');
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toContain('*.key');
  });
});

describe('E2E: notes', () => {
  // M5: note text composes in $EDITOR ([MAP:editor]), not via a prompt
  it('add and read a note on HEAD', async () => {
    const root = makeRepo('note', 1);
    const app = new TuiApp(root);
    await app.refresh();
    const ed = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-note-')), 'ed.sh');
    fs.writeFileSync(ed, '#!/bin/sh\nprintf "review note here\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('notes-edit', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    const note = g(root, 'notes show HEAD');
    expect(note).toContain('review note here');
  });
});
