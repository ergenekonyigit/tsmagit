// M3 Branch Commands + Branch Git Variables + Auxiliary rows: b S spinout,
// orphan + dwim checkout-or-create, checkout-remote-ref, shelve/unshelve,
// delete confirm wordings, dirty hard-confirm on reset, description via
// $EDITOR handoff.
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3b-${name}-`));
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

describe('Branch Commands', () => {
  it('b S spinout creates a branch at HEAD and stays put when clean', async () => {
    const root = makeRepo('spinout');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'side';
    await app.execCommand('branch-spinout', []);
    expect(g(root, 'branch --show-current').trim()).toBe('master');
    expect(g(root, 'rev-parse side').trim()).toBe(g(root, 'rev-parse HEAD').trim());
  });

  it('b S behaves as spinoff (switches) when the worktree is dirty', async () => {
    const root = makeRepo('spinoutdirty');
    fs.appendFileSync(path.join(root, 'f1.txt'), 'carry\n');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'side';
    await app.execCommand('branch-spinout', []);
    expect(g(root, 'branch --show-current').trim()).toBe('side');
    expect(fs.readFileSync(path.join(root, 'f1.txt'), 'utf8')).toContain('carry');
  });

  it('b s spinoff moves unpushed commits over and rewinds the old branch ([lisp] magit--branch-spinoff)', async () => {
    const root = makeRepo('spinrewind');
    // local-tracking upstream so merge-base/rewind machinery engages
    g(root, 'branch base');
    g(root, 'config branch.master.remote .');
    g(root, 'config branch.master.merge refs/heads/base');
    fs.writeFileSync(path.join(root, 'w.txt'), 'unpushed\n');
    g(root, 'add .'); g(root, 'commit -q -m unpushed');
    const oldTip = g(root, 'rev-parse master').trim();
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'side';
    await app.execCommand('branch-spinoff', []);
    // the unpushed commits MOVE: side sits at the old tip...
    expect(g(root, 'branch --show-current').trim()).toBe('side');
    expect(g(root, 'rev-parse side').trim()).toBe(oldTip);
    // ...and master is rewound to the fork point
    expect(g(root, 'rev-parse master').trim()).toBe(g(root, 'rev-parse base').trim());
    // the new branch tracks the same upstream
    expect(g(root, 'rev-parse --abbrev-ref side@{upstream}').trim()).toBe('base');
  });

  it('b S spinout rewinds the current branch to the fork point when clean', async () => {
    const root = makeRepo('spinoutrewind');
    g(root, 'branch base');
    g(root, 'config branch.master.remote .');
    g(root, 'config branch.master.merge refs/heads/base');
    fs.writeFileSync(path.join(root, 'w.txt'), 'unpushed\n');
    g(root, 'add .'); g(root, 'commit -q -m unpushed');
    const oldTip = g(root, 'rev-parse master').trim();
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'side';
    await app.execCommand('branch-spinout', []);
    expect(g(root, 'branch --show-current').trim()).toBe('master');
    expect(g(root, 'rev-parse side').trim()).toBe(oldTip);
    expect(g(root, 'rev-parse master').trim()).toBe(g(root, 'rev-parse base').trim());
  });

  it('delete confirm wording "Delete unmerged branch %s" gates -D', async () => {
    const root = makeRepo('delunmerged');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'f2.txt'), 'f\n');
    g(root, 'add .'); g(root, 'commit -q -m featwork');
    g(root, 'checkout -q master');
    const app = new TuiApp(root);
    await app.refresh();
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
      .gatedConfirm = async r => { prompts.push(String(r.prompt)); return false; };
    (app as unknown as { pickBranch: () => Promise<string | undefined> })
      .pickBranch = async () => 'feat';
    await app.execCommand('branch-delete', []);
    expect(prompts[0]).toBe('Delete unmerged branch feat');
    // declined -> still exists
    expect(g(root, 'branch --list feat')).toContain('feat');
  });

  it('region over sibling branches offers batch delete ("Delete %d branches")', async () => {
    const root = makeRepo('delmulti');
    g(root, 'branch b1'); g(root, 'branch b2');
    const app = new TuiApp(root);
    await app.refresh();
    // fabricate a region over two branch sections in the refs buffer
    await app.showRefsBuffer('master');
    const rows = app.buffer.rows;
    const brRows = rows.map((r, i) => ({ r, i })).filter(x =>
      x.r.sectionStart !== undefined && x.r.section.type === 'branch'
      && ['b1', 'b2'].some(b => x.r.text.includes(b)));
    if (brRows.length >= 2) {
      app.buffer.cursor = brRows[0]!.i;
      app.buffer.setMark();
      app.buffer.cursor = brRows[1]!.i;
      let pluralAsked = '';
      (app as unknown as { gatedConfirm: (r: Record<string, unknown>) => Promise<boolean> })
        .gatedConfirm = async r => { pluralAsked = String(r.pluralPrompt); return true; };
      await app.execCommand('branch-delete', []);
      expect(pluralAsked).toBe('Delete %d branches');
      expect(g(root, 'branch --list')).not.toContain('b1');
      expect(g(root, 'branch --list')).not.toContain('b2');
    }
  });

  it('resetting the dirty current branch backwards hard-confirms', async () => {
    const root = makeRepo('resetchk');
    g(root, 'checkout -q -b feat');
    fs.writeFileSync(path.join(root, 'f2.txt'), 'x\n');
    g(root, 'add .'); g(root, 'commit -q -m featwork');
    // stay on feat; make it dirty so a backwards reset loses changes
    fs.appendFileSync(path.join(root, 'f1.txt'), 'dirty\n');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickBranch: () => Promise<string | undefined> }).pickBranch = async () => 'feat';
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => 'HEAD~1';
    let asked = false;
    (app as unknown as { confirm: (p: string) => Promise<boolean> }).confirm = async p => {
      asked = p.startsWith('Uncommitted changes will be lost.');
      return false;
    };
    await app.execCommand('branch-reset', []);
    expect(asked).toBe(true);
    // declined -> branch tip unchanged
    expect(g(root, 'log --oneline -1 feat')).toContain('featwork');
  });

  it('shelve/unshelve roundtrip moves refs through refs/shelved/', async () => {
    const root = makeRepo('shelve');
    g(root, 'branch shelved-one');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickBranch: () => Promise<string | undefined> }).pickBranch = async () => 'shelved-one';
    await app.execCommand('branch-shelve', []);
    const shelved = g(root, "'for-each-ref' '--format=%(refname)'");
    expect(shelved).toContain('refs/shelved/');
    expect(shelved).toMatch(/refs\/shelved\/\d{4}-\d{2}-\d{2}-shelved-one/);
    expect(g(root, 'branch --list shelved-one').trim()).toBe('');
    // unshelve by the date-prefixed name
    const name = /refs\/shelved\/(\S+)/.exec(shelved)![1];
    (app as unknown as { pickFrom: () => Promise<string | undefined> }).pickFrom = async () => name;
    await app.execCommand('branch-unshelve', []);
    expect(g(root, 'branch --list shelved-one')).toContain('shelved-one');
  });
});

describe('Auxiliary Branch Commands', () => {
  it('orphan branch checkout starts with an empty history', async () => {
    const root = makeRepo('orphan');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'fresh-root';
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef = async () => 'HEAD';
    await app.execCommand('branch-orphan', []);
    expect(g(root, 'symbolic-ref --short HEAD').trim()).toBe('fresh-root');
    // orphan HEAD has no commits yet; rev-list fails on the unborn branch
    let countFailed = false;
    try { execSync('git rev-list --count HEAD', { cwd: root, encoding: 'utf8' }); } catch { countFailed = true; }
    expect(countFailed).toBe(true);
  });

  it('dwim checkout-or-create checks out resolvable input', async () => {
    const root = makeRepo('dwim1');
    g(root, 'branch existing');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'existing';
    await app.execCommand('branch-or-checkout', []);
    expect(g(root, 'branch --show-current').trim()).toBe('existing');
  });

  it('dwim checkout-or-create falls back to create with a start point', async () => {
    const root = makeRepo('dwim2');
    const app = new TuiApp(root);
    await app.refresh();
    const answers = ['brand-new', 'HEAD'];
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => answers.shift()!;
    await app.execCommand('branch-or-checkout', []);
    expect(g(root, 'branch --show-current').trim()).toBe('brand-new');
    expect(g(root, 'rev-parse brand-new').trim()).toBe(g(root, 'rev-parse HEAD').trim());
  });

  it('checkout-remote-ref fetches one ref and checks out FETCH_HEAD', async () => {
    const root = makeRepo('remoteref');
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-m3b-bare-'));
    execSync('git init -q --bare .', { cwd: bare });
    g(root, 'checkout -q -b topic');
    fs.writeFileSync(path.join(root, 'topic.txt'), 't\n');
    g(root, 'add .'); g(root, 'commit -q -m topicwork');
    g(root, `remote add origin ${bare}`);
    g(root, 'push -q origin topic');
    g(root, 'checkout -q master');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote = async () => 'origin';
    (app as unknown as { pickFrom: () => Promise<string | undefined> }).pickFrom = async () => 'topic';
    await app.execCommand('branch-checkout-remote', []);
    // detached at the fetched commit
    expect(app.repo.detached || g(root, 'log --oneline -1').includes('topicwork')).toBe(true);
    fs.rmSync(bare, { recursive: true, force: true });
  });
});

describe('Branch Git Variables', () => {
  it('description composes in $EDITOR via git branch --edit-description', async () => {
    const root = makeRepo('desc');
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
    const ed = path.join(probe, 'ed.sh');
    fs.writeFileSync(ed, '#!/bin/sh\ncat "$1" > .desc-seen; printf "release branch\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      const app = new TuiApp(root);
      await app.refresh();
      await app.execCommand('branch-edit-description', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    // git stores the description under branch.<name>.description
    expect(g(root, 'config branch.master.description')).toContain('release branch');
  });

  it('repo-default group sets pull.rebase and remote.pushDefault from the configure submenu', async () => {
    const root = makeRepo('repodefault');
    g(root, 'remote add origin https://example.com/x.git');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote = async () => 'origin';
    await app.execCommand('branch-set-pushdefault', []);
    expect(g(root, 'config remote.pushDefault').trim()).toBe('origin');
    await app.execCommand('branch-toggle-rebase', []);
    expect(g(root, 'config branch.master.rebase').trim()).toBe('true');
  });
});
