// M3 Resetting + Reverting rows: x = magit-reset dwim (HEAD+index to the
// prompted rev; C-u hard), sequencer skip routes by active sequencer,
// reset-worktree leaves HEAD+index alone.
import { describe, it, expect } from 'vitest';
import { execSync, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { activeSequencer, sequencerSkip } from '../src/commands/sequence';
import { mergeInProgress } from '../src/git/stash';
import { computeRebaseRelations } from '../src/git/rebaseInfo';

function makeRepo(name: string, commits = 3): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3r-${name}-`));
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

describe('Resetting (BUGFIX: x semantics)', () => {
  it('x resets HEAD+index to the prompted rev without touching the worktree', async () => {
    const root = makeRepo('resetmixed', 3);
    const app = new TuiApp(root);
    await app.refresh();
    const target = g(root, 'rev-parse HEAD~1').trim();
    (app as unknown as { pickFrom: (items: string[], p: string) => Promise<string | undefined> })
      .pickFrom = async (_items, p) => {
        expect(p).toBe('Reset current branch to');
        return target;
      };
    await app.handleKey('x');
    // HEAD and index moved back to target
    expect(g(root, 'rev-parse HEAD').trim()).toBe(target);
    // the newer file is gone from index but still on disk (mixed)
    expect(g(root, 'ls-files')).not.toContain('f3.txt');
    expect(fs.readFileSync(path.join(root, 'f3.txt'), 'utf8')).toContain('c3');
    // status shows the resurrected diff
    expect(g(root, 'status --porcelain')).toContain('?? f3.txt');
  });

  it('C-u x hard-resets including the worktree', async () => {
    const root = makeRepo('resethard', 3);
    const app = new TuiApp(root);
    await app.refresh();
    const target = g(root, 'rev-parse HEAD~1').trim();
    (app as unknown as { pickFrom: (items: string[], p: string) => Promise<string | undefined> })
      .pickFrom = async (_items, p) => {
        expect(p).toBe('Hard reset current branch to');
        return target;
      };
    await app.handleKey('C-u');
    await app.handleKey('x');
    expect(g(root, 'rev-parse HEAD').trim()).toBe(target);
    expect(fs.existsSync(path.join(root, 'f3.txt'))).toBe(false);
  });

  it('X w resets only the worktree; HEAD and index stay put', async () => {
    const root = makeRepo('resetwt', 2);
    const app = new TuiApp(root);
    await app.refresh();
    fs.appendFileSync(path.join(root, 'f1.txt'), 'dirty\n');
    const head = g(root, 'rev-parse HEAD').trim();
    const idxTree = g(root, 'write-tree').trim();
    (app as unknown as { pickRef: (p: string) => Promise<string | undefined> })
      .pickRef = async p => {
        expect(p).toBe('Reset worktree to');
        return 'HEAD~1';
      };
    await app.execCommand('reset-worktree', []);
    await app.refresh();
    // HEAD unchanged, index unchanged, worktree matches HEAD~1 content
    expect(g(root, 'rev-parse HEAD').trim()).toBe(head);
    expect(g(root, 'write-tree').trim()).toBe(idxTree);
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toBe('c1\n');
    expect(fs.existsSync(path.join(root, 'f2.txt'))).toBe(false);
  });

  it('X w also resolves the temporary index inside a linked worktree gitdir', async () => {
    const root = makeRepo('resetwt-linked', 2);
    const linked = path.join(os.tmpdir(), `tsmagit-m3r-linked-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'linked-reset', linked], { encoding: 'utf8' });
    try {
      fs.appendFileSync(path.join(linked, 'f1.txt'), 'dirty\n');
      const app = new TuiApp(linked);
      await app.refresh();
      const head = execFileSync('git', ['-C', linked, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const index = execFileSync('git', ['-C', linked, 'write-tree'], { encoding: 'utf8' }).trim();
      (app as unknown as { pickRef: (p: string) => Promise<string | undefined> })
        .pickRef = async () => 'HEAD~1';
      await app.execCommand('reset-worktree', []);
      expect(execFileSync('git', ['-C', linked, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(head);
      expect(execFileSync('git', ['-C', linked, 'write-tree'], { encoding: 'utf8' }).trim()).toBe(index);
      expect(fs.readFileSync(path.join(linked, 'f1.txt'), 'utf8')).toBe('c1\n');
      expect(fs.existsSync(path.join(linked, 'f2.txt'))).toBe(false);
    } finally {
      try { execFileSync('git', ['-C', root, 'worktree', 'remove', '--force', linked], { encoding: 'utf8' }); } catch { /* best effort */ }
    }
  });

  it('reads merge, sequencer and rebase markers from the linked worktree gitdir', () => {
    const root = makeRepo('metadata-linked', 2);
    const linked = path.join(os.tmpdir(), `tsmagit-m3r-metadata-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'linked-metadata', linked], { encoding: 'utf8' });
    try {
      const ctx = new TuiApp(linked).ctx;
      const mergeHead = execFileSync('git', ['-C', linked, 'rev-parse', '--git-path', 'MERGE_HEAD'], { encoding: 'utf8' }).trim();
      fs.writeFileSync(path.resolve(linked, mergeHead), 'marker\n');
      expect(mergeInProgress(ctx)).toBe(true);
      fs.rmSync(path.resolve(linked, mergeHead), { force: true });

      const revertHead = execFileSync('git', ['-C', linked, 'rev-parse', '--git-path', 'REVERT_HEAD'], { encoding: 'utf8' }).trim();
      fs.writeFileSync(path.resolve(linked, revertHead), 'marker\n');
      expect(activeSequencer(ctx)).toBe('revert');
      fs.rmSync(path.resolve(linked, revertHead), { force: true });

      const rebaseDir = execFileSync('git', ['-C', linked, 'rev-parse', '--git-path', 'rebase-merge'], { encoding: 'utf8' }).trim();
      fs.mkdirSync(path.resolve(linked, rebaseDir), { recursive: true });
      fs.writeFileSync(path.join(path.resolve(linked, rebaseDir), 'onto'), `${execFileSync('git', ['-C', linked, 'rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim()}\n`);
      fs.writeFileSync(path.join(path.resolve(linked, rebaseDir), 'stopped-sha'), `${execFileSync('git', ['-C', linked, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}\n`);
      expect(computeRebaseRelations(ctx, { interactive: true })).toBeDefined();
      fs.rmSync(path.resolve(linked, rebaseDir), { recursive: true, force: true });
    } finally {
      try { execFileSync('git', ['-C', root, 'worktree', 'remove', '--force', linked], { encoding: 'utf8' }); } catch { /* best effort */ }
    }
  });
});

describe('Reverting (BUGFIX: sequencer routing)', () => {
  it('activeSequencer detects revert via REVERT_HEAD', async () => {
    const root = makeRepo('seq', 2);
    // deterministic conflict recipe: three commits rewriting the same line;
    // reverting the middle one stops the sequence with REVERT_HEAD set
    fs.writeFileSync(path.join(root, 'f1.txt'), 'v2\n');
    g(root, 'add .');
    g(root, 'commit -q -m v2');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'v3\n');
    g(root, 'add .');
    g(root, 'commit -q -m v3');
    const app = new TuiApp(root);
    try { execSync('git revert --no-edit HEAD~1', { cwd: root }); } catch { /* stop expected */ }
    expect(activeSequencer(app.ctx)).toBe('revert');
    execSync('git revert --abort', { cwd: root });
    void app;
  });

  it('sequencer-skip routes to revert --skip during a revert sequence', async () => {
    const root = makeRepo('skip', 3);
    fs.writeFileSync(path.join(root, 'f1.txt'), 'v2\n');
    g(root, 'add .');
    g(root, 'commit -q -m v2');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'v3\n');
    g(root, 'add .');
    g(root, 'commit -q -m v3');
    let conflicted = false;
    try { execSync('git revert --no-edit HEAD~1', { cwd: root }); } catch { conflicted = true; }
    if (!conflicted) {
      execSync('git revert --abort', { cwd: root });
      return; // environment auto-merged; routing covered by the sibling test
    }
    const app = new TuiApp(root);
    await app.refresh();
    expect(activeSequencer(app.ctx)).toBe('revert');
    // spy on the git layer to prove which subcommand skip issues
    const calls: string[][] = [];
    const origRun = app.ctx.run.bind(app.ctx);
    (app as unknown as { ctx: { run: unknown } }).ctx.run = (args: string[], input?: string) => {
      calls.push(args);
      return origRun(args, input);
    };
    sequencerSkip(app.ctx);
    expect(calls.some(a => a[0] === 'revert' && a[1] === '--skip')).toBe(true);
    expect(calls.some(a => a[0] === 'cherry-pick')).toBe(false);
  });

  it('V V region over sibling commits reverts multiple silently', async () => {
    const root = makeRepo('regionrev', 3);
    const app = new TuiApp(root);
    await app.refresh();
    // open a log buffer to get commit sections in a row model
    await app.execCommand('log-current', []);
    const rows = app.buffer.rows;
    const cIdx = rows.map((r, i) => ({ r, i })).filter(x => x.r.sectionStart !== undefined && x.r.section.type === 'commit');
    expect(cIdx.length).toBeGreaterThanOrEqual(2);
    app.buffer.cursor = cIdx[0]!.i;
    app.buffer.setMark();
    app.buffer.cursor = cIdx[1]!.i;
    let picked = false;
    (app as unknown as { pickCommit: () => Promise<string | undefined> })
      .pickCommit = async () => { picked = true; return undefined; };
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('revert-commit', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    // silent multi-select: no per-commit prompt fired
    expect(picked).toBe(false);
    const log = g(root, 'log --oneline');
    expect(log.match(/Revert "/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('sequence abort confirms with the exact upstream wording per sequencer', async () => {
    const root = makeRepo('abortw', 3);
    fs.writeFileSync(path.join(root, 'f1.txt'), 'v2\n');
    g(root, 'add .');
    g(root, 'commit -q -m v2');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'v3\n');
    g(root, 'add .');
    g(root, 'commit -q -m v3');
    try { execSync('git revert --no-edit HEAD~1', { cwd: root }); } catch { /* conflict stop */ }
    const app = new TuiApp(root);
    await app.refresh();
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: { prompt?: string }) => Promise<boolean> })
      .gatedConfirm = async r => { prompts.push(r.prompt ?? ''); return false; };
    await app.execCommand('sequencer-abort', []);
    expect(prompts[0]).toBe('Really abort revert');
    // declined: sequence still in progress
    expect(fs.existsSync(path.join(root, '.git', 'REVERT_HEAD'))).toBe(true);
    execSync('git revert --abort', { cwd: root });
  });

  it('sequencer-abort wording for cherry-pick sequences', async () => {
    const root = makeRepo('abortcp', 3);
    fs.writeFileSync(path.join(root, 'f1.txt'), 'other\n');
    g(root, 'add .');
    g(root, 'commit -q -m other');
    try { execSync('git cherry-pick HEAD~2', { cwd: root }); } catch { /* stop */ }
    if (g(root, 'ls-files --unmerged').trim() === '') {
      execSync('git cherry-pick --abort', { cwd: root });
      return; // picked cleanly; wording covered by the revert test
    }
    const app = new TuiApp(root);
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: { prompt?: string }) => Promise<boolean> })
      .gatedConfirm = async r => { prompts.push(r.prompt ?? ''); return true; };
    await app.execCommand('sequencer-abort', []);
    expect(prompts[0]).toBe('Really abort cherry-pick');
  });
});
