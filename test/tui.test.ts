// Headless smoke test for the TuiApp: builds status buffer, exercises key
// handling and transient navigation without a real terminal.
import { describe, it, expect, beforeAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { Screen } from '../src/ui/screen';

function makeRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-tui-'));
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name T');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  g('add .');
  g('commit -q -m initial');
  fs.writeFileSync(path.join(root, 'b.txt'), 'new\n');
  fs.appendFileSync(path.join(root, 'a.txt'), 'two\n');
  return root;
}

describe('TuiApp headless', () => {
  let root: string;
  let app: TuiApp;

  beforeAll(async () => {
    root = makeRepo();
    app = new TuiApp(root);
    await app.refresh();
  });

  it('builds the status buffer with sections', () => {
    const text = app.buffer.rows.map(r => r.text).join('\n');
    expect(text).toContain('Untracked files:');
    expect(text).toContain('Unstaged changes:');
    expect(text).toContain('Recent commits:');
    expect(text).toContain('initial');
  });

  it('paints rows into a screen', () => {
    const s = new Screen(80, 24);
    app.buffer.paint(s, 0, 23);
    const plain = s.renderPlain();
    expect(plain).toContain('Unstaged changes:');
  });

  it('navigation keys move cursor', async () => {
    const before = app.buffer.cursor;
    await app.handleKey('j');
    expect(app.buffer.cursor).toBe(before + 1);
    await app.handleKey('C-p');
    expect(app.buffer.cursor).toBe(before);
  });

  it('? opens dispatch transient, ESC closes', async () => {
    await app.handleKey('?');
    expect(app.transient.active).toBe(true);
    expect(app.transient.currentName).toBe('dispatch');
    const menu = app.transient.renderMenuLines().join('\n');
    expect(menu).toContain('Branching');
    expect(menu).toContain('Committing');
    await app.handleKey('ESC');
    expect(app.transient.active).toBe(false);
  });

  it('z opens stash submenu then ESC pops back to nothing', async () => {
    await app.handleKey('?');
    await app.handleKey('z');
    expect(app.transient.currentName).toBe('stash');
    await app.handleKey('ESC');
    // ESC inside stash closed whole transient (stack reset)
    expect(app.transient.active).toBe(false);
  });

  it('stage at point moves file into index', async () => {
    // put cursor on b.txt row
    const idx = app.buffer.rows.findIndex(r => r.text.includes('b.txt'));
    expect(idx).toBeGreaterThanOrEqual(0);
    app.buffer.cursor = idx;
    await app.handleKey('s');
    // after refresh, b.txt should be in indexChanges
    const files = app.repo.indexChanges.map(c => c.file);
    expect(files).toContain('b.txt');
  });

  it('unstage at point moves it back', async () => {
    // stage b.txt first (previous test left it staged)
    const st = await app.refresh().then(() => app.repo.indexChanges.map(c => c.file));
    if (st.includes('b.txt')) {
      const idx = app.buffer.rows.findIndex(r => r.text.includes('b.txt') && r.section.type !== 'hunk');
      expect(idx).toBeGreaterThanOrEqual(0);
      app.buffer.cursor = idx;
      await app.handleKey('u');
      // a newly-added file returns to UNTRACKED when unstaged (git semantics)
      const anywhere = [
        ...app.repo.workingTreeChanges.map(c => c.file),
        ...app.repo.untrackedFiles.map(c => c.file),
      ];
      expect(anywhere).toContain('b.txt');
    }
  });

  it('does not report success or run post-effect refresh for a non-zero result', async () => {
    const refreshed = await app.run(() => ({ code: 2, stdout: '', stderr: 'invalid patch' }), 'Should not succeed');
    expect(refreshed).toBe(false);
    expect(app.statusMessage).toContain('operation failed (exit 2)');
    expect(app.statusMessage).not.toContain('Should not succeed');
  });

  it('commit via $EDITOR handoff creates a commit', async () => {
    // stage everything first
    await app.run(() => undefined);
    execSync('git add -A', { cwd: root });
    await app.refresh();
    // the message is composed in .git/COMMIT_EDITMSG by an external editor
    const ed = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-')), 'ed.sh');
    fs.writeFileSync(ed, '#!/bin/sh\nprintf "test commit msg\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-create', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    const log = execSync('git log --oneline', { cwd: root, encoding: 'utf8' });
    expect(log).toContain('test commit msg');
  });
});
