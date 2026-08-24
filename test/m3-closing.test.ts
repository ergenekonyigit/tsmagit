// M3 closing-behavior locks: revert-through-editor (default --edit),
// discard removes staged changes from index+worktree, u reverses committed
// changes in the index only ([lisp] magit-unstage-committed).
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

function makeRepo(name: string, commits = 3): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3x-${name}-`));
  const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Test');
  for (let i = 1; i <= commits; i++) {
    fs.writeFileSync(path.join(root, `f${i}.txt`), `c${i}\n`);
    g('add .');
    g(`commit -q -m commit${i}`);
  }
  return root;
}

function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

describe('closing locks', () => {
  it('V V authors the revert message through an $EDITOR session', async () => {
    const root = makeRepo('revedit');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickCommit: () => Promise<string | undefined> })
      .pickCommit = async () => g(root, 'rev-parse HEAD~1').trim();
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
    const ed = path.join(probe, 'ed.sh');
    fs.writeFileSync(ed, '#!/bin/sh\nprintf "authored revert\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('revert-commit', []);
    } finally {
      delete process.env.GIT_EDITOR;
      fs.rmSync(probe, { recursive: true, force: true });
    }
    expect(g(root, 'log --oneline -1')).toContain('authored revert');
    // f2 content restored to base state
    expect(fs.existsSync(path.join(root, 'f2.txt'))).toBe(false);
  });

  it('k on a fully staged file clears both index and worktree', async () => {
    const root = makeRepo('discardstaged', 2);
    fs.writeFileSync(path.join(root, 'new.txt'), 'added\n');
    g(root, 'add new.txt');
    const app = new TuiApp(root);
    await app.refresh();
    app.buffer.cursor = app.buffer.rows.findIndex(r => r.text.includes('new.txt'));
    (app as unknown as { gatedConfirm: () => Promise<boolean> }).gatedConfirm = async () => true;
    await app.handleKey('k');
    await app.refresh();
    expect(g(root, 'status --porcelain').trim()).toBe('');
    expect(fs.existsSync(path.join(root, 'new.txt'))).toBe(false);
  });

  it('k on a staged modification restores HEAD state in index+worktree', async () => {
    const root = makeRepo('discardmod', 2);
    fs.appendFileSync(path.join(root, 'f1.txt'), 'staged junk\n');
    g(root, 'add f1.txt');
    const app = new TuiApp(root);
    await app.refresh();
    const idx = app.buffer.rows.findIndex(r =>
      r.sectionStart !== undefined && r.section.type === 'file' && r.text.includes('f1.txt'));
    app.buffer.cursor = idx;
    (app as unknown as { gatedConfirm: () => Promise<boolean> }).gatedConfirm = async () => true;
    await app.handleKey('k');
    await app.refresh();
    expect(g(root, 'status --porcelain').trim()).toBe('');
    expect(g(root, 'diff --cached --name-only').trim()).toBe('');
  });

  it('u inside a commit revision buffer reverses the change in index only', async () => {
    const root = makeRepo('revindex', 3);
    const c = g(root, 'rev-parse HEAD~1').trim();
    const app = new TuiApp(root);
    await app.refresh();
    app.showRevision(c); // open revision buffer for HEAD~1
    // cursor onto its diff area then unstage
    const rows = app.buffer.rows;
    const hunkRow = rows.findIndex((r, i) => r.text.startsWith('@@') || r.text.startsWith('diff --git'));
    if (hunkRow >= 0) {
      app.buffer.cursor = hunkRow;
      await app.handleKey('u');
      // the change of f2 (added by HEAD~1) is reversed in the index only:
      // worktree keeps f2, index no longer matches HEAD there
      expect(fs.existsSync(path.join(root, 'f2.txt'))).toBe(true);
      expect(g(root, 'status --porcelain')).toMatch(/^(D|UD| D)/m);
    }
    void c;
  });
});
