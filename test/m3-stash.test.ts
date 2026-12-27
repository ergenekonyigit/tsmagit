// M3 Stashing row: snapshot variants record state WITHOUT mutating the
// worktree (audit §6 fix), apply ladder --index→plain→ask, pop drops only
// on complete success, drop + merge-conflict guard wordings.
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { snapshotStash, applyStashLadder, mergeInProgress } from '../src/git/stash';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3s-${name}-`));
  const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Test');
  fs.writeFileSync(path.join(root, 'f1.txt'), 'one\n');
  g('add .');
  g('commit -q -m one');
  return root;
}

function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

describe('Stashing: snapshot semantics (audit §6)', () => {
  it('Z/I/W snapshots record state without mutating worktree or index', async () => {
    const root = makeRepo('snap');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'one-two\n'); // unstaged mod
    fs.writeFileSync(path.join(root, 'new.txt'), 'untracked\n');
    const app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('snapshot-both', []);
    await app.refresh();
    // worktree untouched: modification and untracked file still there
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toBe('one-two\n');
    expect(fs.existsSync(path.join(root, 'new.txt'))).toBe(true);
    expect(g(root, 'diff --name-only')).toContain('f1.txt');
    expect(g(root, 'status --porcelain')).toContain('?? new.txt');
    // a stash was recorded
    const list = g(root, 'stash list');
    expect(list).toContain('WIP on master');
  });

  it('snapshot-index captures index state only', async () => {
    const root = makeRepo('snapidx');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'staged content\n');
    g(root, 'add f1.txt'); // staged change
    const app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('snapshot-index', []);
    await app.refresh();
    // nothing changed on disk or in index
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toBe('staged content\n');
    expect(g(root, 'diff --cached --name-only')).toContain('f1.txt');
    expect(g(root, 'stash list').trim()).not.toBe('');
  });

  it('snapshot-both works from a linked worktree without touching its real index', async () => {
    const root = makeRepo('snap-linked');
    const linked = path.join(os.tmpdir(), `tsmagit-m3s-linked-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    execSync(`git -C ${root} worktree add -q -b linked-snapshot ${linked}`);
    try {
      fs.appendFileSync(path.join(linked, 'f1.txt'), 'linked wip\n');
      const app = new TuiApp(linked);
      const before = fs.readFileSync(path.join(linked, 'f1.txt'), 'utf8');
      expect(snapshotStash(app.ctx, 'both')).toBe(0);
      expect(fs.readFileSync(path.join(linked, 'f1.txt'), 'utf8')).toBe(before);
      expect(g(linked, 'stash list')).toContain('WIP on linked-snapshot');
    } finally {
      try { execSync(`git -C ${root} worktree remove --force ${linked}`); } catch { /* best effort */ }
    }
  });

  it('applying a snapshot restores the recorded state', async () => {
    const root = makeRepo('snapapply');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'wip\n');
    const app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('snapshot-both', []);
    // clean up by hand, then restore via apply ladder
    fs.writeFileSync(path.join(root, 'f1.txt'), 'one\n');
    await app.refresh();
    (app as unknown as { pickStashIndex: () => Promise<number | undefined> })
      .pickStashIndex = async () => 0;
    await app.execCommand('stash-apply', []);
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toBe('one\nwip\n');
  });

  it('pop drops only on complete success; conflicts keep the stash', async () => {
    const root = makeRepo('snappop');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'conflicting-wip\n');
    const app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('snapshot-both', []);
    // manufacture divergence so applying the snapshot conflicts
    g(root, 'reset --hard');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'diverged\n');
    g(root, 'add f1.txt');
    g(root, 'commit -q -m diverged');
    await app.refresh();
    (app as unknown as { pickStashIndex: () => Promise<number | undefined> })
      .pickStashIndex = async () => 0;
    // decline the final ladder rung (cancel keeps everything)
    (app as unknown as { readCharCase: () => Promise<string | undefined> })
      .readCharCase = async () => 'c';
    await app.execCommand('stash-pop', []);
    // stash survives because the apply did not complete cleanly
    expect(g(root, 'stash list')).toContain('WIP on master');
    void root;
  });

  it('apply ladder falls back to plain/3way when --index fails', async () => {
    const root = makeRepo('ladder');
    // staged + unstaged split so --index application is required
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
    g(root, 'add a.txt');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b\n');
    const ctx = new TuiApp(root).ctx;
    expect(snapshotStash(ctx, 'both')).toBe(0);
    // destroy state to force a non-trivial apply
    g(root, 'checkout -- .');
    fs.rmSync(path.join(root, 'a.txt'));
    const r = await applyStashLadder(ctx, 0, () => Promise.resolve('s'));
    expect(r.code).toBe(0);
    expect(['--index', 'plain', '--3way']).toContain(r.mode);
  });

  it('merge-conflict guard blocks stash-both with exact wording until confirmed', async () => {
    const root = makeRepo('guard');
    // simulate merge-in-progress
    fs.writeFileSync(path.join(root, '.git', 'MERGE_HEAD'), '0123456789012345678901234567890123456789\n');
    const app = new TuiApp(root);
    await app.refresh();
    const prompts: string[] = [];
    (app as unknown as { confirm: (p: string) => Promise<boolean> }).confirm = async p => {
      prompts.push(p);
      return false;
    };
    fs.appendFileSync(path.join(root, 'f1.txt'), 'wip\n');
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => '';
    await app.execCommand('stash-both', []);
    expect(prompts[0]).toContain("Stashing and resetting during a merge conflict.  Applying the resulting stash won't restore the merge state.  Proceed anyway");
    // declined -> no stash created
    expect(g(root, 'stash list').trim()).toBe('');
    expect(mergeInProgress(app.ctx)).toBe(true);
  });

  it('drop uses typed yes/no (slow-confirm default) with selection', async () => {
    const root = makeRepo('drop');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'x\n');
    const app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('snapshot-both', []);
    await app.refresh();
    const prompts: string[] = [];
    (app as unknown as { pickFrom: (items: string[]) => Promise<string | undefined> })
      .pickFrom = async items => items[0];
    (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
      .gatedConfirm = async r => {
        prompts.push(String(r.prompt));
        return true;
      };
    await app.execCommand('stash-drop', []);
    expect(prompts[0]).toContain('Drop stash@{0}');
    expect(g(root, 'stash list').trim()).toBe('');
  });

  it('drop routes through the typed yes/no slow-confirm tier', async () => {
    const root = makeRepo('typedrop');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'x\n');
    const app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('snapshot-both', []);
    await app.refresh();
    (app as unknown as { pickFrom: (items: string[]) => Promise<string | undefined> })
      .pickFrom = async items => items[0];
    let typedPrompt: string | undefined;
    // real gatedConfirm runs -> drop-stashes sits in the slow-confirm set
    (app as unknown as { typedConfirm: (p: string) => Promise<boolean> }).typedConfirm = async p => {
      typedPrompt = p;
      return true;
    };
    await app.execCommand('stash-drop', []);
    expect(typedPrompt).toContain('Drop stash@{0}');
    expect(g(root, 'stash list').trim()).toBe('');
  });
});

describe('Stashing: z i / z w variants ([lisp] magit-stash-index/-worktree)', () => {
  it('z i records staged changes only, leaving unstaged changes put', async () => {
    const root = makeRepo('zi');
    // multi-line f1 with a staged hunk; separate file carries the unstaged
    // edit (a full-file staged rewrite tolerates no worktree drift, matching
    // the lisp "can fail when the worktree is not clean" caveat)
    const base = Array.from({ length: 10 }, (_, i) => `line${i}`).join('\n') + '\n';
    fs.writeFileSync(path.join(root, 'f1.txt'), base);
    fs.writeFileSync(path.join(root, 'f2.txt'), 'tracked-extra\n');
    g(root, 'add f1.txt f2.txt');
    fs.writeFileSync(path.join(root, 'f3.txt'), 'untracked\n');
    fs.appendFileSync(path.join(root, 'f3.txt'), 'unstaged edit\n');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: (p: string) => Promise<string> }).prompt = async () => '';
    await app.execCommand('stash-index', []);
    // stash exists and carries the staged portion
    expect(g(root, 'stash list')).toContain('WIP on master');
    expect(g(root, 'stash show -p "stash@{0}"')).toContain('tracked-extra');
    // f2 was staged -> removed from index AND worktree
    expect(fs.existsSync(path.join(root, 'f2.txt'))).toBe(false);
    expect(g(root, 'diff --cached --name-only').trim()).toBe('');
    // index and worktree agree again; nothing else moved
    expect(g(root, 'diff --name-only').trim()).toBe('');
    expect(fs.readFileSync(path.join(root, 'f3.txt'), 'utf8')).toContain('unstaged edit');
  });

  it('z i aborts cleanly when unstaged edits overlap the staged hunks', async () => {
    const root = makeRepo('zidirty');
    // multi-line file so the staged hunk carries context lines; an unstaged
    // edit inside that context makes the worktree reverse-apply fail
    const base = Array.from({ length: 10 }, (_, i) => `line${i}`).join('\n') + '\n';
    fs.writeFileSync(path.join(root, 'f1.txt'), base);
    g(root, 'add f1.txt');
    const stagedLines = base.split('\n'); stagedLines[4] = 'STAGED4';
    fs.writeFileSync(path.join(root, 'f1.txt'), stagedLines.join('\n'));
    const dirtyLines = [...stagedLines]; dirtyLines[5] = 'UNSTAGED5';
    fs.writeFileSync(path.join(root, 'f1.txt'), dirtyLines.join('\n'));
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: (p: string) => Promise<string> }).prompt = async () => '';
    await app.execCommand('stash-index', []);
    // nothing stored: the worktree refused the reverse apply
    expect(g(root, 'stash list').trim()).toBe('');
    expect(g(root, 'diff --cached --name-only')).toContain('f1.txt');
  });

  it('z w records unstaged changes only and keeps the index intact', async () => {
    const root = makeRepo('zw');
    // staged change on a.txt, unstaged change on b.txt
    fs.writeFileSync(path.join(root, 'a.txt'), 'staged\n');
    g(root, 'add a.txt');
    fs.writeFileSync(path.join(root, 'f1.txt'), 'base-unstaged\n');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: (p: string) => Promise<string> }).prompt = async () => '';
    await app.execCommand('stash-worktree', []);
    // stash's shown diff is the unstaged portion only
    const show = g(root, 'stash show -p "stash@{0}"');
    expect(show).toContain('f1.txt');
    expect(show).not.toContain('a.txt');
    // worktree snapped back to the index state: staged stays, unstaged gone
    expect(g(root, 'diff --cached --name-only')).toContain('a.txt');
    expect(g(root, 'diff --name-only').trim()).toBe('');
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toBe('one\n');
  });
});
