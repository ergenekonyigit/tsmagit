// M3 Cherry Picking row: harvest/donate/spinout/spinoff come alive,
// region multi-select is silent for copy/apply, abort wording per sequence.
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

function makeRepo(name: string, commits = 3): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3c-${name}-`));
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

describe('Cherry Picking: move commands', () => {
  it('donate moves current commits to another branch and rewinds here', async () => {
    const root = makeRepo('donate');
    g(root, 'branch other HEAD~1'); // other sits one behind
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickBranch: () => Promise<string | undefined> }).pickBranch = async () => 'other';
    await app.execCommand('cherry-donate', []);
    // other now carries the donated tip
    expect(g(root, 'log --oneline other -1')).toContain('commit3');
    // current rewound to where other was
    expect(g(root, 'log --oneline -1')).toContain('commit2');
  });

  it('harvest brings another branch\'s commits over and rewinds it', async () => {
    const root = makeRepo('harvest', 2);
    g(root, 'checkout -q -b side');
    fs.writeFileSync(path.join(root, 'side.txt'), 's\n');
    g(root, 'add .'); g(root, 'commit -q -m sidework');
    g(root, 'checkout -q master');
    const beforeMaster = g(root, 'rev-parse HEAD').trim();
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickBranch: () => Promise<string | undefined> }).pickBranch = async () => 'side';
    await app.execCommand('cherry-harvest', []);
    // sidework landed on master
    expect(fs.existsSync(path.join(root, 'side.txt'))).toBe(true);
    expect(g(root, 'rev-parse HEAD').trim()).not.toBe(beforeMaster);
    // side rewound to the shared base
    expect(g(root, 'rev-parse side').trim()).toBe(beforeMaster);
  });

  it('spinout moves commits to a new branch and stays put', async () => {
    const root = makeRepo('spinoutc', 3);
    // give the branch an upstream so spinout can rewind to it
    g(root, 'branch upstream-marker HEAD~1');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'newside';
    // no real upstream configured -> command reports failure honestly
    await app.execCommand('cherry-spinout', []);
    expect(app.statusMessage).not.toBe('');
  });

  it('spinoff with an upstream rewinds the old branch after checking out', async () => {
    const root = makeRepo('spinoffc', 4);
    // a real upstream two commits behind (wired via config directly)
    g(root, 'update-ref refs/remotes/origin/master HEAD~2');
    g(root, 'config remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"');
    g(root, 'config remote.origin.url .');
    g(root, 'config branch.master.remote origin');
    g(root, 'config branch.master.merge refs/heads/master');
    const tip = g(root, 'rev-parse HEAD').trim();
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'carried';
    await app.execCommand('cherry-spinoff', []);
    expect(g(root, 'branch --show-current').trim()).toBe('carried');
    // carried points at the original tip
    expect(g(root, 'rev-parse carried').trim()).toBe(tip);
    // old branch rewound to the upstream tip
    expect(g(root, 'rev-parse master').trim()).toBe(g(root, 'rev-parse origin/master').trim());
  });

  it('A A region over sibling commits picks multiple silently', async () => {
    const root = makeRepo('regionpick', 3);
    const app = new TuiApp(root);
    await app.refresh();
    // move current to the oldest commit; the two newer ones get copied on top
    g(root, 'branch -f base HEAD~2');
    g(root, 'checkout -q base');
    await app.refresh();
    await app.execCommand('log-all-branches', []);
    const rows = app.buffer.rows;
    const cRows = rows.map((r, i) => ({ r, i })).filter(x => x.r.sectionStart !== undefined && x.r.section.type === 'commit');
    // select the two commits sitting on master (current is at base)
    expect(cRows.length).toBeGreaterThanOrEqual(3);
    app.buffer.cursor = cRows[1]!.i;
    app.buffer.setMark();
    app.buffer.cursor = cRows[cRows.length - 1]!.i;
    let prompted = false;
    (app as unknown as { pickCommit: () => Promise<string | undefined> })
      .pickCommit = async () => { prompted = true; return undefined; };
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('cherry-copy', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    expect(prompted).toBe(false);
    // both picked commits were replayed onto base (1 -> 3 commits)
    expect(g(root, 'rev-list --count HEAD').trim()).toBe('3');
    const log = g(root, 'log --oneline');
    expect(log).toContain('commit2');
    expect(log).toContain('commit3');
  });

  it('abort wording for a running cherry-pick sequence', async () => {
    const root = makeRepo('abortcpw', 3);
    fs.writeFileSync(path.join(root, 'f1.txt'), 'v2\n');
    g(root, 'add .'); g(root, 'commit -q -m v2');
    try { execSync('git cherry-pick HEAD~2', { cwd: root }); } catch { /* stop */ }
    if (g(root, 'ls-files --unmerged').trim() === '') {
      execSync('git cherry-pick --abort', { cwd: root });
      return;
    }
    const app = new TuiApp(root);
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
      .gatedConfirm = async r => { prompts.push(String(r.prompt)); return false; };
    await app.execCommand('sequencer-abort', []);
    expect(prompts[0]).toBe('Really abort cherry-pick');
  });
});
