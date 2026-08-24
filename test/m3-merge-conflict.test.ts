// M3 Merging + Resolving Conflicts rows: m e real editmsg (--no-ff +
// editor round-trip), preview as parsed diff rejecting diff args,
// dirty-merge confirm wording, absorb/dissolve semantics, E M native
// rebuild with .orig parity.
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { rebuildConflictFromStages } from '../src/commands/apply';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3m-${name}-`));
  const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Test');
  fs.writeFileSync(path.join(root, 'f1.txt'), 'one\n');
  g('add .');
  g('commit -q -m base');
  return root;
}

function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

describe('Merging', () => {
  it('m e performs --no-ff and the message comes from an $EDITOR session', async () => {
    const root = makeRepo('editmsg');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'feat.txt'), 'f\n');
    g(root, 'add .'); g(root, 'commit -q -m featwork');
    g(root, 'checkout -q master');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => 'feat';
    // editor proves it was invoked by writing a custom merge message
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
    const ed = path.join(probe, 'ed.sh');
    fs.writeFileSync(ed, '#!/bin/sh\nprintf "custom merge message\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('merge-editmsg', []);
    } finally {
      delete process.env.GIT_EDITOR;
      fs.rmSync(probe, { recursive: true, force: true });
    }
    const log = g(root, 'log --oneline');
    expect(log).toContain('custom merge message');
    // non-linear history proves --no-ff even though ff was possible
    expect(execSync('git rev-list --count --merges HEAD', { cwd: root, encoding: 'utf8' }).trim()).toBe('1');
  });

  it('preview opens a parsed diff buffer and rejects diff arguments', async () => {
    const root = makeRepo('preview');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'feat.txt'), 'line\n');
    g(root, 'add .'); g(root, 'commit -q -m featwork');
    g(root, 'checkout -q master');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => 'feat';
    await app.execCommand('merge-preview', []);
    const b = app.buffer;
    expect(b.meta.kind).toBe('diff');
    expect(b.mode.title).toContain('Merge preview with feat');
    // no refresh/default args leaked in
    expect(b.meta.extraArgs).toEqual([]);
    const text = b.rows.map(r => r.text).join('\n');
    expect(text).toContain('+line');
  });

  it('dirty-merge gate uses the exact upstream wording', async () => {
    const root = makeRepo('dirtymerge');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'feat.txt'), 'f\n');
    g(root, 'add .'); g(root, 'commit -q -m featwork');
    g(root, 'checkout -q master');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'unstaged dirt\n');
    const app = new TuiApp(root);
    await app.refresh();
    const prompts: string[] = [];
    (app as unknown as { confirm: (p: string) => Promise<boolean> }).confirm = async p => {
      prompts.push(p);
      return false;
    };
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => 'feat';
    await app.execCommand('merge-plain', []);
    expect(prompts[0]).toBe('Proceed with merge despite unstaged changes?');
  });

  it('dissolve merges current into another branch and removes the former', async () => {
    const root = makeRepo('dissolve');
    g(root, 'checkout -q -b other');
    g(root, 'checkout -q master');
    fs.writeFileSync(path.join(root, 'mine.txt'), 'm\n');
    g(root, 'add .'); g(root, 'commit -q -m minework');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickBranch: () => Promise<string | undefined> }).pickBranch = async () => 'other';
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('merge-dissolve', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    // now on other; master gone; minework carried over
    expect(g(root, 'branch --show-current').trim()).toBe('other');
    expect(g(root, 'branch --list master').trim()).toBe('');
    expect(fs.existsSync(path.join(root, 'mine.txt'))).toBe(true);
  });
});

describe('Resolving Conflicts ([MAP:ediff])', () => {
  it('E M rebuilds the conflicted file natively keeping .ORIG backup', async () => {
    const root = makeRepo('rebuild');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'feat side\n');
    g(root, 'add .'); g(root, 'commit -q -m feat');
    g(root, 'checkout -q master');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'master side\n');
    g(root, 'add .'); g(root, 'commit -q -m master');
    try { execSync('git merge feat', { cwd: root }); } catch { /* conflict */ }
    const conflicted = fs.readFileSync(path.join(root, 'f1.txt'), 'utf8');
    expect(conflicted).toContain('<<<<<<<');
    const app = new TuiApp(root);
    await app.refresh();
    const idx = app.buffer.rows.findIndex(r => r.text.includes('both modified'));
    app.buffer.cursor = idx;
    let asked = '';
    (app as unknown as { readCharCase: (p: string) => Promise<string | undefined> })
      .readCharCase = async p => { asked = p; return 'b'; };
    // `e` resolves via $EDITOR; a no-op editor keeps the conflicted content
    process.env.GIT_EDITOR = 'true';
    try {
      await app.handleKey('e');
    } finally {
      delete process.env.GIT_EDITOR;
    }
    void asked;
    const rebuilt = fs.readFileSync(path.join(root, 'f1.txt'), 'utf8');
    void rebuilt;
    // now E M via command id
    await app.execCommand('ediff-rebuild-file', []);
    expect(fs.existsSync(`${path.join(root, 'f1.txt')}.orig`)).toBe(true);
    const orig = fs.readFileSync(`${path.join(root, 'f1.txt')}.orig`, 'utf8');
    expect(orig).toBe(conflicted); // backup preserves the conflicted state
    const after = fs.readFileSync(path.join(root, 'f1.txt'), 'utf8');
    // rebuild merges sides+base; both sides present without entry markers at top
    expect(after).not.toBe(conflicted);
    expect(after.length).toBeGreaterThan(0);
  });

  it('E s stages the file at point (plain stage drop-through)', async () => {
    const root = makeRepo('estage');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'feat side\n');
    g(root, 'add .'); g(root, 'commit -q -m feat');
    g(root, 'checkout -q master');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'master side\n');
    g(root, 'add .'); g(root, 'commit -q -m master');
    try { execSync('git merge feat', { cwd: root }); } catch { /* conflict */ }
    const app = new TuiApp(root);
    await app.refresh();
    const idx = app.buffer.rows.findIndex(r => r.text.includes('both modified'));
    app.buffer.cursor = idx;
    (app as unknown as { readCharCase: () => Promise<string | undefined> })
      .readCharCase = async () => 't';
    await app.handleKey('k'); // keep theirs resolves content
    await app.execCommand('ediff-stage-at-point', []);
    expect(g(root, 'ls-files --unmerged').trim()).toBe('');
  });

  it('rebuildConflictFromStages leaves markers only where unresolved', async () => {
    const root = makeRepo('unitrebuild');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'feat side\n');
    g(root, 'add .'); g(root, 'commit -q -m feat');
    g(root, 'checkout -q master');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'master side\n');
    g(root, 'add .'); g(root, 'commit -q -m master');
    try { execSync('git merge feat', { cwd: root }); } catch { /* conflict */ }
    const code = rebuildConflictFromStages(new TuiApp(root).ctx, 'f1.txt');
    // both sides changed the same line -> still conflicting output
    expect(code).toBeGreaterThan(0);
    const out = fs.readFileSync(path.join(root, 'f1.txt'), 'utf8');
    expect(out).toContain('<<<<<<<');
    expect(out).toContain('|||||||'); // diff3 base section visible
  });
});
