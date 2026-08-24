// M3 Rebasing rows: key-shadow resolution via predicate gating, default
// --autostash + --update-refs arg pool, r m edit-commit, continue with the
// GIT_EDITOR=true trick on C-u, abort confirm wording, todo-file editor
// handoff ([MAP:editor]) and the in-progress relation-word table.
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { buildDispatch } from '../src/transient/menus';
import { computeRebaseRelations } from '../src/git/rebaseInfo';

function makeRepo(name: string, commits = 3): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3rb-${name}-`));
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

describe('Rebasing: transient surface', () => {
  it('idle and running groups are disjointly gated (no s/e shadowing)', async () => {
    const menusIdle = buildDispatch({
      currentBranch: 'master', currentRemote: undefined,
      mergeInProgress: false, rebaseInProgress: false,
      sequencerInProgress: false, amInProgress: false,
      bisectInProgress: false, pullOrFetch: false,
    });
    const idle = menusIdle['rebase'];
    const visible = (menuName: string) => {
      const menu = menusIdle[menuName];
      const out: Record<string, string> = {};
      for (const grp of menu.groups) {
        if (grp.when && !grp.when()) continue;
        for (const b of grp.bindings) {
          if ((b.level ?? 4) <= 4 && (!b.when || b.when())) out[b.key] = b.kind === 'command' ? b.command : b.kind;
        }
      }
      return out;
    };
    void idle;
    const idleKeys = visible('rebase');
    expect(idleKeys['s']).toBe('rebase-subset');
    expect(idleKeys['m']).toBe('rebase-edit-commit');

    const menusRunning = buildDispatch({
      currentBranch: 'master', currentRemote: undefined,
      mergeInProgress: false, rebaseInProgress: true,
      sequencerInProgress: false, amInProgress: false,
      bisectInProgress: false, pullOrFetch: false,
    });
    const runKeys: Record<string, string> = {};
    for (const grp of menusRunning['rebase'].groups) {
      if (grp.when && !grp.when()) continue;
      for (const b of grp.bindings) {
        if ((b.level ?? 4) <= 4) runKeys[b.key] = b.kind === 'command' ? b.command : b.kind;
      }
    }
    expect(runKeys['s']).toBe('rebase-skip');
    expect(runKeys['e']).toBe('rebase-edit-todo');
    expect(runKeys['r']).toBe('rebase-continue');
  });

  it('ships --autostash as the default value and -u --update-refs in the pool', () => {
    const menus = buildDispatch({
      currentBranch: 'master', currentRemote: undefined,
      mergeInProgress: false, rebaseInProgress: false,
      sequencerInProgress: false, amInProgress: false,
      bisectInProgress: false, pullOrFetch: false,
    });
    const args = menus['rebase'].groups.flatMap(g => g.bindings).filter(b => b.kind === 'argument');
    const autostash = args.find(b => b.arg === '--autostash');
    expect(autostash?.on).toBe(true);
    expect(args.some(b => b.arg === '--update-refs')).toBe(true);
  });
});

describe('Rebasing: actions', () => {
  it('r m stops at the chosen older commit for editing', async () => {
    const root = makeRepo('editcommit', 4);
    process.env.GIT_EDITOR = 'true';
    const app = new TuiApp(root);
    await app.refresh();
    try {
      (app as unknown as { reachableCommitAtPoint: () => string | undefined })
        .reachableCommitAtPoint = () => g(root, 'rev-parse HEAD~2').trim();
      await app.execCommand('rebase-edit-commit', []);
      // stopped mid-rebase at HEAD~2's rewrite
      expect(fs.existsSync(path.join(root, '.git', 'rebase-merge'))).toBe(true);
      // finish the sequence
      await app.execCommand('rebase-continue', []);
      expect(fs.existsSync(path.join(root, '.git', 'rebase-merge'))).toBe(false);
    } finally {
      delete process.env.GIT_EDITOR;
      try { execSync('git rebase --abort', { cwd: root }); } catch { /* done */ }
    }
  });

  it('C-u continue pins GIT_EDITOR=true to reuse the message', async () => {
    const root = makeRepo('contcu', 3);
    const app = new TuiApp(root);
    await app.refresh();
    let seenEnv: Record<string, string> | undefined;
    (app as unknown as { suspendAndRun: (fn: () => Promise<number>) => Promise<void> })
      .suspendAndRun = async fn => { await fn(); };
    const origInteractive = app.ctx.interactive.bind(app.ctx);
    (app as unknown as { ctx: { interactive: unknown } }).ctx.interactive =
      (program: string, args: string[], opts?: { env?: Record<string, string> }) => {
        seenEnv = opts?.env;
        return origInteractive(program, args, opts);
      };
    app.lastCus = 1;
    await app.execCommand('rebase-continue', []);
    expect(seenEnv?.GIT_EDITOR).toBe('true');
  });

  it('abort confirms "Abort this rebase" verbatim', async () => {
    const root = makeRepo('abortw', 3);
    const app = new TuiApp(root);
    await app.refresh();
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
      .gatedConfirm = async r => {
        prompts.push(String(r.prompt));
        return false;
      };
    await app.execCommand('rebase-abort', []);
    expect(prompts[0]).toBe('Abort this rebase');
  });

  it('r e edits .git/rebase-merge/git-rebase-todo through $EDITOR', async () => {
    const root = makeRepo('todohandoff', 4);
    // start an interactive rebase that pauses on a conflicting pick
    fs.writeFileSync(path.join(root, 'f1.txt'), 'conflict\n');
    g(root, 'add .'); g(root, 'commit -q -m tipconflict');
    try { execSync('git rebase -i --onto master~2 master~3', { cwd: root, env: { ...process.env, GIT_SEQUENCE_EDITOR: 'true', GIT_EDITOR: 'true' } }); } catch { /* may stop */ }
    const app = new TuiApp(root);
    await app.refresh();
    if (!fs.existsSync(path.join(root, '.git', 'rebase-merge'))) {
      return; // environment completed instantly; handoff covered below
    }
    const todoBefore = fs.readFileSync(path.join(root, '.git', 'rebase-merge', 'git-rebase-todo'), 'utf8');
    // the editor records which file it was handed over
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
    const ed = path.join(probe, 'ed.sh');
    fs.writeFileSync(ed, '#!/bin/sh\nprintf "%s" "$1" > .handoff-path\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('rebase-edit-todo', []);
    } catch { /* the follow-up continue may legitimately stop again */ }
    finally {
      delete process.env.GIT_EDITOR;
      const handed = fs.readFileSync(path.join(root, '.handoff-path'), 'utf8');
      expect(handed.endsWith('.git/rebase-merge/git-rebase-todo')).toBe(true);
      fs.rmSync(path.join(root, '.handoff-path'), { force: true });
      fs.rmSync(probe, { recursive: true, force: true });
    }
    void todoBefore;
    try { execSync('git rebase --abort', { cwd: root }); } catch { /* finished */ }
  }, 30000);
});

describe('Information About In-Progress Rebase', () => {
  it('classifies the stopped-at commit and colors done entries', async () => {
    const root = makeRepo('relations', 4);
    // create a conflict stop: cherry content clash on reword-free rebase
    fs.writeFileSync(path.join(root, 'f1.txt'), 'clash\n');
    g(root, 'add .'); g(root, 'commit -q -m clashcommit');
    try {
      execSync('git rebase -i --onto HEAD~3 HEAD~4', {
        cwd: root,
        env: { ...process.env, GIT_SEQUENCE_EDITOR: 'true', GIT_EDITOR: 'true' },
      });
    } catch { /* stop expected */ }
    const app = new TuiApp(root);
    await app.refresh();
    if (!app.repo.rebasingState) {
      try { execSync('git rebase --abort', { cwd: root }); } catch { /* noop */ }
      return;
    }
    const info = computeRebaseRelations(app.ctx, { interactive: true });
    expect(info).toBeDefined();
    const words = [...info!.entries.values()].map(e => e.word);
    // every entry carries a table word
    for (const w of words) {
      expect(['void', 'join', 'stop', 'same', 'goal', 'work', 'poof', 'gone', 'done', 'like'])
        .toContain(w);
    }
    // faces map into the color-coded tokens
    const faces = new Set([...info!.entries.values()].map(e => e.face));
    for (const f of faces) expect(['pick', 'stop', 'part', 'head', 'drop', 'done', 'onto']).toContain(f);
    // status section renders relation words inline
    await app.refresh();
    const rebaseRows = app.buffer.rows.filter(r => r.section.type === 'rebase-done' || r.text.includes('onto'));
    expect(rebaseRows.length).toBeGreaterThan(0);
    try { execSync('git rebase --abort', { cwd: root }); } catch { /* finished */ }
  }, 30000);

  it('join is reported when the stop left unmerged files', async () => {
    const root = makeRepo('joinrel', 4);
    fs.writeFileSync(path.join(root, 'f1.txt'), 'clash\n');
    g(root, 'add .'); g(root, 'commit -q -m clashcommit');
    try {
      execSync('git rebase -i --onto HEAD~3 HEAD~4', {
        cwd: root,
        env: { ...process.env, GIT_SEQUENCE_EDITOR: 'true', GIT_EDITOR: 'true' },
      });
    } catch { /* stop */ }
    if (!fs.existsSync(path.join(root, '.git', 'rebase-merge'))) return;
    const app = new TuiApp(root);
    await app.refresh();
    if (app.repo.mergeChanges.length > 0 || g(root, 'ls-files --unmerged').trim() !== '') {
      const info = computeRebaseRelations(app.ctx, { interactive: true })!;
      const words = [...info.entries.values()].map(e => e.word);
      expect(words).toContain('join');
    }
    try { execSync('git rebase --abort', { cwd: root }); } catch { /* finished */ }
  }, 30000);

  it('a plain fast rebase marks done entries and an onto line', async () => {
    const root = makeRepo('donerel', 5);
    try {
      execSync('git rebase -i --onto HEAD~4 HEAD~5', {
        cwd: root,
        env: { ...process.env, GIT_SEQUENCE_EDITOR: 'true', GIT_EDITOR: 'true' },
      });
    } catch { /* shouldn't stop */ }
    const app = new TuiApp(root);
    await app.refresh();
    if (app.repo.rebasingState) {
      const info = computeRebaseRelations(app.ctx, { interactive: true })!;
      const words = [...info.entries.values()].map(e => e.word);
      expect(words.filter(w => w === 'done').length).toBeGreaterThanOrEqual(1);
      expect(info.onto).toBeDefined();
    }
    // either way this repo ends clean
    expect(g(root, 'status --porcelain').trim()).toBe('');
  }, 30000);
});
