// E2E: merge, cherry-pick, revert, reset flows.
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-seq-${name}-`));
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Test');
  fs.writeFileSync(path.join(root, 'base.txt'), 'base\n');
  g('add .');
  g('commit -q -m base');
  return root;
}
function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

describe('E2E: sequence operations', () => {
  it('cherry-pick a commit from a branch', async () => {
    const root = makeRepo('cherry');
    g(root, 'checkout -q -b side');
    fs.writeFileSync(path.join(root, 'side.txt'), 'side work\n');
    g(root, 'add .');
    g(root, 'commit -q -m side-commit');
    const sideHash = g(root, 'rev-parse HEAD').trim();
    g(root, 'checkout -q master');

    const app = new TuiApp(root);
    await app.refresh();
    // mock commit picker to return the side branch hash
    (app as unknown as { pickCommit: () => Promise<string | undefined> }).pickCommit = async () => sideHash;
    await app.execCommand('cherry-copy', []);
    expect(fs.existsSync(path.join(root, 'side.txt'))).toBe(true);
    expect(g(root, 'log --oneline')).toContain('side-commit');
  });

  it('revert a commit', async () => {
    const root = makeRepo('revert');
    fs.writeFileSync(path.join(root, 'doomed.txt'), 'temp\n');
    g(root, 'add .');
    g(root, 'commit -q -m add-doomed');
    const doomedHash = g(root, 'rev-parse HEAD').trim();

    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickCommit: () => Promise<string | undefined> }).pickCommit = async () => doomedHash;
    // revert commits through the editor handoff; keep the default message
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('revert-commit', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    expect(fs.existsSync(path.join(root, 'doomed.txt'))).toBe(false);
    expect(g(root, 'log --oneline')).toContain('Revert');
  });

  it('reset soft keeps changes staged in index', async () => {
    const root = makeRepo('resetsoft');
    fs.writeFileSync(path.join(root, 'wip.txt'), 'wip\n');
    g(root, 'add .');
    g(root, 'commit -q -m add-wip');
    const prevHash = g(root, 'rev-parse HEAD~1').trim();

    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => prevHash;
    await app.execCommand('reset-soft', []);
    // wip.txt content should be back in the index (staged)
    const staged = g(root, 'diff --cached --name-only');
    expect(staged).toContain('wip.txt');
  });

  it('fast-forward merge another branch', async () => {
    const root = makeRepo('mergeff');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'feat.txt'), 'feat\n');
    g(root, 'add .');
    g(root, 'commit -q -m feat-work');
    g(root, 'checkout -q master');

    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickBranch: () => Promise<string | undefined> }).pickBranch = async () => 'feat';
    await app.execCommand('merge-absorb', []); // merge + delete source
    expect(fs.existsSync(path.join(root, 'feat.txt'))).toBe(true);
    expect(g(root, 'log --oneline')).toContain('feat-work');
    // absorb removes the merged branch afterwards
    expect(g(root, 'branch --list feat').trim()).toBe('');
  });
});
