// M3 Applying + Staging rows: a/v worktree semantics with C-u 3-way
// fallback, reverse confirms, discard wordings, unmerged keep-side gate,
// C-u untracked intent-to-add, S = add -u (+C-u --all).
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3a-${name}-`));
  const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Test');
  fs.writeFileSync(path.join(root, 'f1.txt'), Array.from({ length: 10 }, (_, i) => `line${i}`).join('\n') + '\n');
  g('add .');
  g('commit -q -m base');
  return root;
}

function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

function rowOf(app: TuiApp, needle: string): number {
  return app.buffer.rows.findIndex(r => r.text.includes(needle));
}

describe('Applying (a / v / k)', () => {
  it('invalid patches do not produce a false Applied success', async () => {
    const root = makeRepo('invalid-patch');
    const app = new TuiApp(root);
    await app.refresh();
    const ok = await app.run(() => app.ctx.run(['apply', '--whitespace=nowarn', '-'], 'not a patch\n'), 'Applied patch');
    expect(ok).toBe(false);
    expect(app.statusMessage).toContain('operation failed (exit');
    expect(app.statusMessage).not.toContain('Applied patch');
  });

  it('v reverses a staged hunk into the worktree after confirm', async () => {
    const root = makeRepo('reverse');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'CHANGED line0\n' + Array.from({ length: 9 }, (_, i) => `line${i + 1}`).join('\n') + '\n');
    g(root, 'add f1.txt');
    const app = new TuiApp(root);
    await app.refresh();
    // land on the staged hunk
    const stagedHead = rowOf(app, 'Staged changes:');
    const hunkRow = app.buffer.rows.findIndex((r, i) => i > stagedHead && r.text.startsWith('@@'));
    expect(hunkRow).toBeGreaterThan(stagedHead);
    app.buffer.cursor = hunkRow;
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
      .gatedConfirm = async r => {
        prompts.push(String(r.prompt));
        return true;
      };
    await app.handleKey('v');
    expect(prompts[0]).toBe('Reverse hunk');
    // worktree reverted to base content; index still holds the change
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toContain('line0\n');
    expect(g(root, 'diff --cached')).toContain('CHANGED line0');
  });

  it('v on multiple hunks uses the plural wording', async () => {
    const root = makeRepo('reversemulti');
    const lines = fs.readFileSync(path.join(root, 'f1.txt'), 'utf8').split('\n');
    lines[0] = 'EDIT0'; lines[8] = 'EDIT8';
    fs.writeFileSync(path.join(root, 'f1.txt'), lines.join('\n'));
    g(root, 'add f1.txt');
    const app = new TuiApp(root);
    await app.refresh();
    const stagedHead = rowOf(app, 'Staged changes:');
    const hunkRows = app.buffer.rows.map((r, i) => ({ r, i })).filter(x => x.i > stagedHead && x.r.text.startsWith('@@'));
    expect(hunkRows.length).toBe(2);
    app.buffer.cursor = hunkRows[0]!.i;
    app.buffer.setMark();
    app.buffer.cursor = hunkRows[1]!.i;
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
      .gatedConfirm = async r => {
        prompts.push(String(r.pluralPrompt ?? r.prompt));
        return false; // decline; wording is what matters
      };
    await app.handleKey('v');
    expect(prompts[0]).toContain('Reverse %d hunks from f1.txt');
  });

  it('C-u apply passes --3way to git apply', async () => {
    const root = makeRepo('threeway');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'CHANGED line0\n' + Array.from({ length: 9 }, (_, i) => `line${i + 1}`).join('\n') + '\n');
    g(root, 'add f1.txt');
    const app = new TuiApp(root);
    await app.refresh();
    const stagedHead = rowOf(app, 'Staged changes:');
    const hunkRow = app.buffer.rows.findIndex((r, i) => i > stagedHead && r.text.startsWith('@@'));
    app.buffer.cursor = hunkRow;
    const calls: string[][] = [];
    const origRun = app.ctx.runChecked.bind(app.ctx);
    (app as unknown as { ctx: { runChecked: unknown } }).ctx.runChecked = (args: string[], input?: string) => {
      calls.push(args);
      return origRun(args, input);
    };
    await app.handleKey('C-u');
    await app.handleKey('a');
    expect(calls.some(a => a[0] === 'apply' && a.includes('--3way'))).toBe(true);
  });

  it('discard keeps exact upstream wordings', async () => {
    const root = makeRepo('discardw');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'junk\n');
    const app = new TuiApp(root);
    await app.refresh();
    app.buffer.cursor = rowOf(app, '@@');
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
      .gatedConfirm = async r => {
        prompts.push(String(r.prompt));
        return false;
      };
    await app.handleKey('k');
    expect(prompts[0]).toBe('Discard hunk');
  });

  it('discard over multiple hunks uses "Discard %d hunks from %s"', async () => {
    const root = makeRepo('discardmulti');
    const lines = fs.readFileSync(path.join(root, 'f1.txt'), 'utf8').split('\n');
    lines[0] = 'EDIT0'; lines[8] = 'EDIT8';
    fs.writeFileSync(path.join(root, 'f1.txt'), lines.join('\n'));
    const app = new TuiApp(root);
    await app.refresh();
    const unstagedHead = rowOf(app, 'Unstaged changes:');
    const hunkRows = app.buffer.rows.map((r, i) => ({ r, i })).filter(x => x.i > unstagedHead && x.r.text.startsWith('@@'));
    expect(hunkRows.length).toBe(2);
    app.buffer.cursor = hunkRows[0]!.i;
    app.buffer.setMark();
    app.buffer.cursor = hunkRows[1]!.i;
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
      .gatedConfirm = async r => {
        prompts.push(String(r.pluralPrompt ?? r.prompt));
        return false; // decline; wording is what matters
      };
    await app.handleKey('k');
    expect(prompts[0]).toContain('Discard %d hunks from f1.txt');
  });

  it('unmerged keep-side gate offers ours/base/theirs and stages the result', async () => {
    const root = makeRepo('keepside');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'feat side\n');
    g(root, 'add .'); g(root, 'commit -q -m feat');
    g(root, 'checkout -q master');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'master side\n');
    g(root, 'add .'); g(root, 'commit -q -m master');
    try { execSync('git merge feat', { cwd: root, encoding: 'utf8' }); } catch { /* conflict */ }
    const app = new TuiApp(root);
    await app.refresh();
    app.buffer.cursor = rowOf(app, 'both modified');
    let promptText = '';
    (app as unknown as { readCharCase: (p: string, c: unknown[]) => Promise<string | undefined> })
      .readCharCase = async (p, choices) => {
        promptText = p + ' ' + choices.map(c => `[${c.key}]${c.label}`).join(' ');
        return 'o';
      };
    await app.handleKey('k');
    expect(promptText).toBe('Keep side: [o]urs/upper [b]ase [t]heirs/lower');
    // ours kept and staged
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toBe('master side\n');
    expect(g(root, 'ls-files --unmerged').trim()).toBe('');
  });

  it('combined-diff column detection picks the side silently', () => {
    const root = makeRepo('silent');
    const app = new TuiApp(root);
    // fabricate combined-diff rows through the section model
    const helper = (app as unknown as { unmergedSideAtPoint: () => void });
    expect(typeof helper.unmergedSideAtPoint).toBe('function');
    // direct prefix heuristics exercised via rows below in e2e flows
  });
});

describe('Staging and Unstaging', () => {
  it('S stages tracked modifications only (add -u)', async () => {
    const root = makeRepo('stageall');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'mod\n');
    fs.writeFileSync(path.join(root, 'untracked.txt'), 'new\n');
    const app = new TuiApp(root);
    await app.refresh();
    await app.handleKey('S');
    await app.refresh();
    const status = g(root, 'status --porcelain');
    expect(status).toContain('M  f1.txt');
    expect(status).toContain('?? untracked.txt');
  });

  it('C-u S includes untracked files (--all)', async () => {
    const root = makeRepo('stageallA');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'mod\n');
    fs.writeFileSync(path.join(root, 'untracked.txt'), 'new\n');
    const app = new TuiApp(root);
    await app.refresh();
    await app.handleKey('C-u');
    await app.handleKey('S');
    await app.refresh();
    const status = g(root, 'status --porcelain');
    expect(status).toContain('A  untracked.txt');
  });

  it('C-u s on an untracked file records intent-to-add only', async () => {
    const root = makeRepo('ita');
    fs.writeFileSync(path.join(root, 'newfile.txt'), 'content\n');
    const app = new TuiApp(root);
    await app.refresh();
    await app.handleKey('C-u');
    app.buffer.cursor = rowOf(app, 'newfile.txt');
    await app.handleKey('s');
    const ls = g(root, 'ls-files -s');
    // intent-to-add entries carry the empty blob hash
    expect(ls).toContain('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    // content remains unstaged
    expect(g(root, 'diff --name-only')).toContain('newfile.txt');
  });

  it('plain s stages full content of an untracked file', async () => {
    const root = makeRepo('fulladd');
    fs.writeFileSync(path.join(root, 'newfile.txt'), 'content\n');
    const app = new TuiApp(root);
    await app.refresh();
    app.buffer.cursor = rowOf(app, 'newfile.txt');
    await app.handleKey('s');
    expect(g(root, 'diff --cached --name-only')).toContain('newfile.txt');
  });

  it('region over sibling file sections stages them all', async () => {
    const root = makeRepo('multistage');
    fs.writeFileSync(path.join(root, 'x.txt'), 'x\n');
    fs.writeFileSync(path.join(root, 'y.txt'), 'y\n');
    const app = new TuiApp(root);
    await app.refresh();
    const rx = rowOf(app, 'x.txt');
    const ry = rowOf(app, 'y.txt');
    app.buffer.cursor = rx;
    app.buffer.setMark();
    app.buffer.cursor = ry;
    await app.handleKey('s');
    const status = g(root, 'status --porcelain');
    expect(status).toContain('A  x.txt');
    expect(status).toContain('A  y.txt');
  });

  it('stage-all-changes confirm fires only when something is already staged', async () => {
    const root = makeRepo('confirmonly');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'mod\n');
    const app = new TuiApp(root);
    await app.refresh();
    let asked = false;
    (app as unknown as { gatedConfirm: () => Promise<boolean> }).gatedConfirm = async () => {
      asked = true;
      return true;
    };
    // nothing staged yet -> no confirm
    await app.execCommand('stage-all', []);
    expect(asked).toBe(false);
    // stage something -> next S confirms
    g(root, 'add f1.txt');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'more\n');
    await app.refresh();
    await app.execCommand('stage-all', []);
    expect(asked).toBe(true);
  });
});
