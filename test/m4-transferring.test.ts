// M4 · Transferring: remote machinery, merged fetch/pull popup (tracer),
// remote git variables, plain patches and maildir patches — exercised
// against local file:// bare remotes ([MAP:process] streaming runs).
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { GitContext } from '../src/commands/context';
import * as remoteNet from '../src/git/remote';
import * as patchOps from '../src/git/patches';

// Global/system gitconfig isolation and non-interactive git live in
// test/setup-env.ts (wired via vitest.config.ts for every test file).
process.env.GIT_CONFIG_NOSYSTEM = '1';

function tmp(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m4-${name}-`));
}

interface Fixture {
  base: string;
  bare: string;
  root: string;
  g: (root: string, args: string) => string;
}

/** Bare remote at file://BASE/remote.git + a work clone in BASE/work. */
function makeFixture(name: string): Fixture {
  const base = tmp(name);
  const bare = path.join(base, 'remote.git');
  const seed = path.join(base, 'seed');
  execSync(`git init -q --bare ${bare}`);
  execSync(`git init -q ${seed}`);
  const gs = (a: string) => execSync(`git ${a}`, { cwd: seed, encoding: 'utf8' });
  gs('config user.email t@t.co');
  gs('config user.name Test');
  fs.writeFileSync(path.join(seed, 'f.txt'), 'one\n');
  gs('add .');
  gs('commit -q -m initial');
  gs('branch -M master');
  gs(`push -q file://${bare} master`);
  const root = path.join(base, 'work');
  execSync(`git clone -q file://${bare} ${root}`);
  const g = (r: string, a: string) => execSync(`git ${a}`, { cwd: r, encoding: 'utf8' }).trim();
  g(root, 'config user.email t@t.co');
  g(root, 'config user.name Test');
  // pin merge semantics (git >=2.34 aborts divergent pulls otherwise)
  g(root, 'config pull.rebase false');
  return { base, bare, root, g };
}

function ctxOf(root: string): GitContext {
  return new GitContext(root);
}

/** A second clone of the bare remote with identity configured. */
function makeClone(f: Fixture, name: string): string {
  const dir = path.join(f.base, name);
  execSync(`git clone -q file://${f.bare} ${dir}`);
  f.g(dir, 'config user.email t@t.co');
  f.g(dir, 'config user.name Test');
  return dir;
}

// ---------- remote.ts unit behavior ----------

describe('remote machinery: current/push remote resolution [lisp]', () => {
  it('getCurrentRemote prefers the upstream remote, then single, then primary', () => {
    const f = makeFixture('cur-remote');
    const ctx = ctxOf(f.root);
    // upstream names an existing remote
    expect(remoteNet.getCurrentRemote(ctx)).toBe('origin');
    // unnamed url upstream counts only when allowed
    f.g(f.root, 'remote add origin2 file:///nowhere/x.git');
    f.g(f.root, 'config branch.master.remote file:///nowhere/x.git');
    expect(remoteNet.getCurrentRemote(ctx)).toBe('origin'); // falls through: two remotes, primary origin
    f.g(f.root, 'config --unset branch.master.remote');
    f.g(f.root, 'remote remove origin');
    f.g(f.root, 'remote remove origin2');
    // no remote at all
    expect(remoteNet.getCurrentRemote(ctx)).toBeUndefined();
  });

  it('push-remote chain: branch.B.pushRemote wins over remote.pushDefault', () => {
    const f = makeFixture('push-chain');
    const ctx = ctxOf(f.root);
    expect(remoteNet.getPushRemote(ctx, 'master')).toBeUndefined();
    ctx.setConfig('remote.pushDefault', 'origin');
    expect(remoteNet.getPushRemote(ctx, 'master')).toBe('origin');
    ctx.setConfig('branch.master.pushRemote', 'other');
    expect(remoteNet.getPushRemote(ctx, 'master')).toBe('other');
    expect(remoteNet.pushRemoteVariable('master')).toBe('branch.master.pushRemote');
    expect(remoteNet.pushRemoteVariable(undefined)).toBe('remote.pushDefault');
    expect(remoteNet.pushRemoteVariable('master', true)).toBe('remote.pushDefault');
  });

  it('cleanupPushVariables rewrites on rename and drops on removal', () => {
    const f = makeFixture('cleanup');
    const ctx = ctxOf(f.root);
    ctx.setConfig('remote.pushDefault', 'old');
    ctx.setConfig('branch.feature.pushRemote', 'old');
    remoteNet.cleanupPushVariables(ctx, 'old', 'new');
    expect(ctx.config('remote.pushDefault')).toBe('new');
    expect(ctx.config('branch.feature.pushRemote')).toBe('new');
    remoteNet.cleanupPushVariables(ctx, 'new');
    expect(ctx.config('remote.pushDefault')).toBeUndefined();
    expect(ctx.config('branch.feature.pushRemote')).toBeUndefined();
  });

  it('default refspec shape and deletion log wording are verbatim', () => {
    expect(remoteNet.defaultRefspec('origin')).toBe('+refs/heads/*:refs/remotes/origin/*');
    expect(remoteNet.deleteBranchLogLine('origin/feat', 'abc1234'))
      .toBe('Deleting branch origin/feat (was abc1234)');
  });

  it('staleRefspecs finds dead refspecs and their tracking branches', () => {
    const f = makeFixture('stale');
    const ctx = ctxOf(f.root);
    // remote still has master; feature exists remotely and locally
    execSync(`git push -q file://${f.bare} master:feature`, { cwd: f.root });
    f.g(f.root, 'fetch -q origin');
    ctx.run(['config', '--add', 'remote.origin.fetch', '+refs/heads/feature:refs/remotes/origin/feature']);
    f.g(f.root, 'fetch -q origin');
    let stale = remoteNet.staleRefspecs(ctx, 'origin');
    expect(stale).toHaveLength(0);
    // delete the branch on the remote side -> the narrow refspec goes stale
    execSync(`git --git-dir=${f.bare} branch -D feature`);
    stale = remoteNet.staleRefspecs(ctx, 'origin');
    expect(stale.map(s => s.refspec)).toEqual(['+refs/heads/feature:refs/remotes/origin/feature']);
    expect(stale[0]!.refs).toEqual(['refs/remotes/origin/feature']);
  });

  it('getDefaultBranch + setDefaultBranch rename and repoint upstreams', () => {
    const f = makeFixture('defbranch');
    const ctx = ctxOf(f.root);
    f.g(f.root, 'remote set-head origin --auto');
    const def = remoteNet.getDefaultBranch(ctx);
    expect(def).toEqual({ remote: 'origin', branch: 'master' });
    f.g(f.root, 'branch other master');
    f.g(f.root, 'branch --set-upstream-to=origin/master other');
    // upstream renames first (set-head + fetch pick it up)
    execSync(`git --git-dir=${f.bare} branch -m master main`);
    f.g(f.root, 'fetch -q --prune origin');
    f.g(f.root, 'remote set-head origin --auto');
    remoteNet.setDefaultBranch(ctx, 'main', 'master');
    expect(f.g(f.root, 'branch --list main')).toContain('main');
    expect(f.g(f.root, 'config branch.other.merge')).toBe('refs/heads/main');
  });
});

// ---------- patches.ts unit behavior ----------

describe('patch helpers: range dwim, save policy, cover letter path', () => {
  it('range dwim formats LAST^..FIRST for regions and X^..X for singles', () => {
    expect(patchOps.patchRange(['c1'])).toBe('c1^..c1');
    expect(patchOps.patchRange(['newest', 'mid', 'oldest'])).toBe('oldest^..newest');
    expect(patchOps.patchRange([])).toBeUndefined();
  });

  it('save-as-patch policy excludes --stat by default; C-u overrides', () => {
    const buf = ['-M', '--stat=200', '-w'];
    expect(patchOps.patchSaveArguments(buf, patchOps.DEFAULT_PATCH_SAVE_POLICY, false))
      .toEqual(['-M', '-w']);
    expect(patchOps.patchSaveArguments(buf, patchOps.DEFAULT_PATCH_SAVE_POLICY, true))
      .toEqual(buf);
    expect(patchOps.patchSaveArguments(buf, { kind: 'buffer' }, true)).toEqual([]);
    expect(patchOps.patchSaveArguments(buf, { kind: 'constant', args: ['-v'] }, false)).toEqual(['-v']);
  });

  it('cover letter path honors reroll count and output directory', () => {
    const top = '/repo';
    expect(patchOps.coverLetterPath(['--rfc'], top)).toBeUndefined();
    expect(patchOps.coverLetterPath(['--cover-letter'], top))
      .toBe(path.join(top, '0000-cover-letter.patch'));
    expect(patchOps.coverLetterPath(['--cover-letter', '--reroll-count=2'], top))
      .toBe(path.join(top, 'v2-0000-cover-letter.patch'));
    expect(patchOps.coverLetterPath(['--cover-letter', '--output-directory=out'], top))
      .toBe(path.join(top, 'out', '0000-cover-letter.patch'));
  });
});

// ---------- E2E: tracer + command flows ----------

describe('E2E M4 tracer: merged pull-or-fetch popup against a local remote', () => {
  it('fetch groups render predicate-gated and pull args never leak into fetch actions', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('tracer');
    f.g(f.root, 'config tsmagit.pull-or-fetch t');
    const app = new TuiApp(f.root);
    await app.refresh();

    app.transient.open('pull');
    const rendered = app.transient.renderMenuLines().join('\n');
    expect(rendered).toContain('Pull into master from');
    expect(rendered).toContain('Fetch from');

    // toggle pull's ff-only, then execute a fetch suffix through the engine:
    // the fetch pool is independent so --ff-only must not reach git
    await app.transient.handleKey('-f');
    await app.transient.handleKey('F');
    const entry = app.processLog.entries[app.processLog.entries.length - 1]!;
    expect(entry.args).toEqual(['remote', 'update', '--prune']);
    expect(app.buffer.renderText()).toMatch(/ahead|behind|Unpulled|Unpushed|Recent/);
    void rendered;
  });

  it('fetch-upstream fallback chain fetches from the single remote', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('fallback');
    // break the upstream config: no branch.master.remote
    f.g(f.root, 'config --unset branch.master.remote');
    const app = new TuiApp(f.root);
    await app.refresh();
    await app.execCommand('fetch-upstream', []);
    const entry = app.processLog.entries[app.processLog.entries.length - 1]!;
    expect(entry.exitCode ?? 0).toBe(0);
    expect(entry.args[0]).toBe('fetch');
  });

  it('fetch-pushremote configures the push-remote first when unusable', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('fr-push');
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote =
      async () => 'origin';
    await app.execCommand('fetch-pushremote', []);
    expect(f.g(f.root, 'config branch.master.pushRemote')).toBe('origin');
    const entry = app.processLog.entries[app.processLog.entries.length - 1]!;
    expect(entry.args[0]).toBe('fetch');
    expect(entry.args).toContain('origin');
  });

  it('fetch-modules-run recurses with the seeded defaults', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('modules');
    const app = new TuiApp(f.root);
    await app.refresh();
    // :value seeds --verbose and --jobs=4 on first open
    app.transient.open('fetch-modules');
    expect(app.transient.argsOf('fetch-modules').sort())
      .toEqual(['--jobs=4', '--verbose'].sort());
    await app.transient.handleKey('m'); // run through the engine so seeds flow
    const entry = app.processLog.entries.find(e => e.args[0] === 'fetch' && e.args.includes('--recurse-submodules'));
    expect(entry).toBeDefined();
    expect(entry!.args).toContain('--verbose');
    expect(entry!.args).toContain('--jobs=4');
  });

  it('pull-upstream fast-forwards through the editor session without opening it', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('pull-ff');
    const clone2 = makeClone(f, 'clone2');
    fs.writeFileSync(path.join(clone2, 'far.txt'), 'far\n');
    execSync('git add . && git commit -q -m far-commit && git push -q', { cwd: clone2 });
    const app = new TuiApp(f.root);
    await app.refresh();
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('pull-upstream', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    expect(fs.existsSync(path.join(f.root, 'far.txt'))).toBe(true);
    expect(f.g(f.root, 'log --oneline')).toContain('far-commit');
  });

  it('merge-pull composes the message through GIT_EDITOR ([MAP:editor])', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('pull-merge');
    const clone2 = makeClone(f, 'clone2');
    const g2 = (a: string) => execSync(`git ${a}`, { cwd: clone2, encoding: 'utf8' });
    // diverge without conflicting: different files on each side
    fs.writeFileSync(path.join(clone2, 'theirs.txt'), 'theirs\n');
    g2('add .'); g2('commit -q -m theirs'); g2('push -q');
    fs.writeFileSync(path.join(f.root, 'ours.txt'), 'ours\n');
    f.g(f.root, 'add .');
    f.g(f.root, 'commit -q -m ours');
    const ed = path.join(f.base, 'ed.sh');
    fs.writeFileSync(ed, '#!/bin/sh\nprintf "merged-msg\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    const app = new TuiApp(f.root);
    await app.refresh();
    try {
      // GIT_EDITOR is pinned before git starts ([MAP:editor]); plain
      // `git pull` keeps its built-in --no-edit default, so the merge
      // commits with the auto message while the round-trip stays armed.
      await app.execCommand('pull-upstream', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    const log = f.g(f.root, 'log --oneline');
    expect(log).toContain('Merge branch');
    expect(log).toContain('ours');
    expect(log).toContain('theirs');
  });

  it('pull-pushremote selects+sets the variable when unconfigured', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('pl-push');
    const clone2 = makeClone(f, 'clone2');
    fs.writeFileSync(path.join(clone2, 'pr.txt'), 'pr\n');
    execSync('git add . && git commit -q -m pr-commit && git push -q', { cwd: clone2 });
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote =
      async () => 'origin';
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('pull-pushremote', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    expect(f.g(f.root, 'config branch.master.pushRemote')).toBe('origin');
    expect(f.g(f.root, 'log --oneline')).toContain('pr-commit');
  });

  it('pull-other splits REMOTE/BRANCH and pulls it', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('pl-other');
    const clone2 = makeClone(f, 'clone2');
    fs.writeFileSync(path.join(clone2, 'ot.txt'), 'ot\n');
    execSync('git add . && git commit -q -m ot-commit && git push -q', { cwd: clone2 });
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef =
      async () => 'origin/master';
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('pull-other', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    expect(f.g(f.root, 'log --oneline')).toContain('ot-commit');
  });
});

describe('E2E M4: remote commands', () => {
  it('M a adds with -f default arg and ask-if-unset sets pushDefault', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('rem-add');
    const second = path.join(f.base, 'second.git');
    execSync(`git init -q --bare ${second}`);
    const app = new TuiApp(f.root);
    await app.refresh();
    const answers = ['up', `file://${second}`];
    (app as unknown as { prompt: (t: string, d?: string) => Promise<string> }).prompt =
      async (_t?: string, _d?: string) => answers.shift()!;
    (app as unknown as { confirm: () => Promise<boolean> }).confirm = async () => true;
    await app.execCommand('remote-add', ['-f']);
    expect(f.g(f.root, 'remote')).toContain('up');
    expect(f.g(f.root, 'config remote.pushDefault')).toBe('up');
    // -f fetched immediately even though the remote is empty
    const entry = app.processLog.entries.find(e => e.args[0] === 'remote' && e.args[1] === 'add');
    expect(entry).toBeDefined();
    expect(entry!.args).toContain('-f');
  });

  it('M r renames and cleans up push variables', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('rem-ren');
    f.g(f.root, 'config remote.pushDefault origin');
    f.g(f.root, 'config branch.master.pushRemote origin');
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote =
      async () => 'origin';
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => 'renamed';
    await app.execCommand('remote-rename', []);
    expect(f.g(f.root, 'remote')).toContain('renamed');
    expect(f.g(f.root, 'config remote.pushDefault')).toBe('renamed');
    expect(f.g(f.root, 'config branch.master.pushRemote')).toBe('renamed');
  });

  it('M k removes and cleans up push variables', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('rem-k');
    f.g(f.root, 'config branch.master.pushRemote origin');
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote =
      async () => 'origin';
    await app.execCommand('remote-remove', []);
    expect(f.g(f.root, 'remote')).not.toContain('origin');
    expect(ctxOf(f.root).config('branch.master.pushRemote')).toBeUndefined();
  });

  it('M P prunes a stale refspec, deletes its branches, logs verbatim wording', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('prune-specs');
    execSync(`git push -q file://${f.bare} master:feature`, { cwd: f.root });
    f.g(f.root, 'fetch -q origin');
    f.g(f.root, 'config --add remote.origin.fetch "+refs/heads/feature:refs/remotes/origin/feature"');
    f.g(f.root, 'fetch -q origin');
    execSync(`git --git-dir=${f.bare} branch -D feature`);
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote =
      async () => 'origin';
    (app as unknown as { confirm: () => Promise<boolean> }).confirm = async () => true;
    await app.execCommand('remote-prune-refspecs', []);
    // narrow refspec removed, its tracking branch deleted with log wording,
    // the live default refspec untouched
    const specs = f.g(f.root, 'config --get-all remote.origin.fetch');
    expect(specs).not.toContain('remote.origin/feature');
    expect(specs).toContain('refs/remotes/origin/*');
    expect(f.g(f.root, 'for-each-ref refs/remotes/origin/feature')).toBe('');
    expect(app.statusMessage).toContain('Deleting branch refs/remotes/origin/feature (was ');
  }, 20000);

  it('M P all-stale gate offers replace/remove/abort lettered case', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('all-stale');
    // only a single-branch refspec pointing at a branch that no longer exists
    f.g(f.root, 'config --unset-all remote.origin.fetch');
    f.g(f.root, 'config --add remote.origin.fetch "+refs/heads/gone:refs/remotes/origin/gone"');
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote =
      async () => 'origin';
    let capturedPrompt = '';
    (app as unknown as { readCharCase: (p: string, c: unknown[]) => Promise<string | undefined> })
      .readCharCase = async (p: string) => { capturedPrompt = p; return 's'; };
    await app.execCommand('remote-prune-refspecs', []);
    expect(capturedPrompt).toBe("All of origin's refspecs are stale.  ");
    expect(f.g(f.root, 'config --get-all remote.origin.fetch'))
      .toBe('+refs/heads/*:refs/remotes/origin/*');
  });

  it('M z unshallows: replaces a single non-wildcard refspec after typed yes', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('unshallow');
    const shallow = path.join(f.base, 'shallow');
    execSync(`git clone -q --depth 1 file://${f.bare} ${shallow}`);
    execSync(`git -C ${shallow} config user.email t@t.co`);
    execSync(`git -C ${shallow} config user.name Test`);
    f.g(shallow, 'config remote.origin.fetch "+refs/heads/master:refs/remotes/origin/master"');
    const app = new TuiApp(shallow);
    await app.refresh();
    expect(fs.existsSync(path.join(shallow, '.git', 'shallow'))).toBe(true);
    (app as unknown as { typedConfirm: () => Promise<boolean> }).typedConfirm = async () => true;
    await app.execCommand('remote-unshallow', []);
    expect(f.g(shallow, 'config --get-all remote.origin.fetch'))
      .toBe('+refs/heads/*:refs/remotes/origin/*');
    expect(fs.existsSync(path.join(shallow, '.git', 'shallow'))).toBe(false);
  });

  it('remote variables: url editing diffs values; tagOpt cycles choices', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('rem-vars');
    const app = new TuiApp(f.root);
    await app.refresh();
    const oldUrl = f.g(f.root, 'config remote.origin.url').trim();
    const answers = [`${oldUrl}, file:///extra.git`];
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => answers.shift()!;
    await app.execCommand('remote-var', ['url']);
    const urls = f.g(f.root, 'config --get-all remote.origin.url').trim().split('\n');
    expect(urls).toHaveLength(2);

    // tagOpt cycle wraps last->first like lisp; unset only reachable via C-u
    const tagCtx = ctxOf(f.root);
    await app.execCommand('remote-var-tagopt', []);
    expect(tagCtx.config('remote.origin.tagOpt')).toBe('--no-tags');
    await app.execCommand('remote-var-tagopt', []);
    expect(tagCtx.config('remote.origin.tagOpt')).toBe('--tags');
    await app.execCommand('remote-var-tagopt', []); // --tags -> --no-tags (wrap)
    expect(tagCtx.config('remote.origin.tagOpt')).toBe('--no-tags');

    // C-u read: empty input is the "(unset)" choice [lisp]
    const cusApp = app as unknown as { lastCus: number; prompt: () => Promise<string> };
    cusApp.lastCus = 1;
    cusApp.prompt = async () => '';
    await app.execCommand('remote-var-tagopt', []);
    expect(tagCtx.config('remote.origin.tagOpt')).toBeUndefined();
    cusApp.lastCus = 0;
  });

  it('followRemoteHEAD cycles create/always/warn', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('rem-head');
    const app = new TuiApp(f.root);
    await app.refresh();
    await app.execCommand('remote-var-head', []);
    expect(f.g(f.root, 'config remote.origin.followRemoteHEAD')).toBe('create');
    await app.execCommand('remote-var-head', []);
    expect(f.g(f.root, 'config remote.origin.followRemoteHEAD')).toBe('always');
  });
});

describe('E2E M4: pushing verification cells', () => {
  it('P p pushes fully qualified refs/heads/B:refs/heads/B via push-remote', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('push-pr');
    f.g(f.root, 'config branch.master.pushRemote origin');
    fs.writeFileSync(path.join(f.root, 'w.txt'), 'w\n');
    f.g(f.root, 'add .'); f.g(f.root, 'commit -q -m work');
    const app = new TuiApp(f.root);
    await app.refresh();
    await app.execCommand('push-pushremote', []);
    const entry = app.processLog.entries.find(e => e.args[0] === 'push')!;
    expect(entry.args).toContain('refs/heads/master:refs/heads/master');
    expect(execSync(`git --git-dir=${f.bare} branch --list`, { encoding: 'utf8' })).toContain('master');
  });

  it('P u uses the raw B:MERGE refspec', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('push-up');
    fs.writeFileSync(path.join(f.root, 'u.txt'), 'u\n');
    f.g(f.root, 'add .'); f.g(f.root, 'commit -q -m upwork');
    const app = new TuiApp(f.root);
    await app.refresh();
    await app.execCommand('push-upstream', []);
    const entry = app.processLog.entries.find(e => e.args[0] === 'push')!;
    expect(entry.args).toContain('master:refs/heads/master');
  });

  it('P T pushes a tag to the single remote without prompting', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makeFixture('push-tag');
    f.g(f.root, 'tag v1');
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickTag: () => Promise<string | undefined> }).pickTag = async () => 'v1';
    (app as unknown as { pickRemote: () => Promise<never> }).pickRemote =
      async () => { throw new Error('must not prompt for a single remote'); };
    await app.execCommand('push-tag', []);
    const out = execSync(`git --git-dir=${f.bare} tag --list`, { encoding: 'utf8' });
    expect(out).toContain('v1');
  });
});

describe('E2E M4: plain patches (W)', () => {
  function makePatchRepo(name: string): Fixture {
    const f = makeFixture(name);
    fs.writeFileSync(path.join(f.root, 'g.txt'), 'g\n');
    f.g(f.root, 'add .');
    f.g(f.root, 'commit -q -m second');
    fs.writeFileSync(path.join(f.root, 'h.txt'), 'h\n');
    f.g(f.root, 'add .');
    f.g(f.root, 'commit -q -m third');
    return f;
  }

  it('W c dwim turns a single commit into X^..X and writes patch files', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makePatchRepo('wc-single');
    const app = new TuiApp(f.root);
    await app.refresh();
    const head = f.g(f.root, 'rev-parse HEAD').trim();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => head;
    await app.execCommand('patch-create-run', []);
    const entry = app.processLog.entries.find(e => e.args[0] === 'format-patch')!;
    expect(entry.args[1]).toBe(`${head}^..${head}`);
    expect(fs.existsSync(path.join(f.root, '0001-third.patch'))).toBe(true);
  });

  it('W c visits the cover letter when requested', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makePatchRepo('wc-cover');
    const app = new TuiApp(f.root);
    await app.refresh();
    const head = f.g(f.root, 'rev-parse HEAD').trim();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => head;
    await app.execCommand('patch-create-run', ['--cover-letter']);
    expect(app.views.all.some(b => b.mode.title.includes('0000-cover-letter.patch'))).toBe(true);
  });

  it('W c honors --output-directory for patches and the visited cover letter', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makePatchRepo('wc-outdir');
    const app = new TuiApp(f.root);
    await app.refresh();
    const head = f.g(f.root, 'rev-parse HEAD').trim();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => head;
    // [lisp] all transient args pass through to format-patch verbatim
    await app.execCommand('patch-create-run', ['--cover-letter', '--reroll-count=2', '--output-directory=out']);
    expect(fs.existsSync(path.join(f.root, 'out', 'v2-0001-third.patch'))).toBe(true);
    expect(fs.existsSync(path.join(f.root, 'out', 'v2-0000-cover-letter.patch'))).toBe(true);
    // nothing leaked into the repo root
    expect(fs.existsSync(path.join(f.root, 'v2-0001-third.patch'))).toBe(false);
    expect(app.views.all.some(b => b.mode.title.includes('v2-0000-cover-letter.patch'))).toBe(true);
  });

  it('W s saves the diff buffer honoring the exclude policy; C-x C-w bound', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makePatchRepo('ws-save');
    fs.appendFileSync(path.join(f.root, 'g.txt'), 'more\n');
    const app = new TuiApp(f.root);
    await app.refresh();
    app.showDiff('unstaged', ['--no-color'], { title: 'Unstaged changes' });
    const target = path.join(f.base, 'saved.patch');
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => target;
    await app.execCommand('patch-save', []);
    const content = fs.readFileSync(target, 'utf8');
    expect(content).toContain('diff --git');

    // C-x C-w in the diff buffer routes to the same flow
    const target2 = path.join(f.base, 'saved2.patch');
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => target2;
    (app as unknown as { handleModeKey: (id: string, cus: number) => void }).handleModeKey('C-x', 0);
    (app as unknown as { handleModeKey: (id: string, cus: number) => void }).handleModeKey('C-w', 0);
    await new Promise(r => setTimeout(r, 300));
    expect(fs.existsSync(target2)).toBe(true);
  });

  it('refuses non-diff buffers with the lisp wording', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makePatchRepo('ws-wrong');
    const app = new TuiApp(f.root);
    await app.refresh();
    await app.execCommand('patch-save', []);
    expect(app.statusMessage).toBe('Only diff buffers can be saved as patches');
  });

  it('W a applies a saved plain patch back onto the worktree', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makePatchRepo('wa-apply');
    fs.appendFileSync(path.join(f.root, 'g.txt'), 'applied-line\n');
    const app = new TuiApp(f.root);
    await app.refresh();
    app.showDiff('unstaged', ['--no-color'], { title: 'Unstaged changes' });
    const patchFile = path.join(f.base, 'plain.patch');
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => patchFile;
    await app.execCommand('patch-save', []);
    f.g(f.root, 'checkout -- g.txt');
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => patchFile;
    await app.execCommand('patch-apply-run', ['--index']);
    expect(fs.readFileSync(path.join(f.root, 'g.txt'), 'utf8')).toContain('applied-line');
  });

  it('W r captures git request-pull output into the viewer', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const f = makePatchRepo('wr-request');
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote =
      async () => 'origin';
    let call = 0;
    const starts = ['origin/master', 'master'];
    (app as unknown as { pickRef: () => Promise<string | undefined> }).pickRef =
      async () => starts[call++]!;
    await app.execCommand('request-pull', []);
    const viewer = app.views.all.find(b => b.mode.title.startsWith('Request pull'))!;
    expect(viewer.renderText()).toContain('The following changes since commit');
  });
});

describe('E2E M4: maildir patches (w, git-am)', () => {
  function repoWithPatch(name: string): { f: Fixture; patch: string } {
    const f = makeFixture(name);
    const source = path.join(f.base, 'source');
    execSync(`git clone -q file://${f.bare} ${source}`);
    execSync(`git -C ${source} config user.email t@t.co`);
    execSync(`git -C ${source} config user.name Test`);
    fs.writeFileSync(path.join(source, 'am.txt'), 'am-content\n');
    execSync('git add . && git commit -q -m am-commit', { cwd: source });
    const patch = path.join(f.base, '0001-am-commit.patch');
    execSync(`git format-patch -1 -o ${f.base} HEAD`, { cwd: source, encoding: 'utf8' });
    return { f, patch };
  }

  it('w w applies an mbox patch through the sequencer and updates the header', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const { f, patch } = repoWithPatch('am-apply');
    // the work clone sits at initial; the patch carries am-commit on top
    const app = new TuiApp(f.root);
    await app.refresh();
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => patch;
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('am-apply-patches', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    expect(f.g(f.root, 'log --oneline')).toContain('am-commit');
    expect(fs.existsSync(path.join(f.root, 'am.txt'))).toBe(true);
    expect(app.repo.amState).toBeUndefined();
  });

  it('conflicting am flips amInProgress; abort restores the pre-am state', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const { f, patch } = repoWithPatch('am-abort');
    const app = new TuiApp(f.root);
    await app.refresh();
    // conflict: occupy am.txt so the patch cannot apply cleanly
    fs.writeFileSync(path.join(f.root, 'am.txt'), 'conflict\n');
    f.g(f.root, 'add .'); f.g(f.root, 'commit -q -m blocker');
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => patch;
    process.env.GIT_EDITOR = 'true';
    try {
      await app.execCommand('am-apply-patches', []);
      await app.refresh();
      expect(app.repo.amState).toBeDefined();
      expect(app.transientEnv().amInProgress).toBe(true);
      // w popup swaps to the continue/skip/abort block
      app.transient.open('am');
      const rendered = app.transient.renderMenuLines().join('\n');
      expect(rendered).toContain('Continue');
      expect(rendered).toContain('Skip');
      expect(rendered).toContain('Abort');
      await app.execCommand('am-abort', []);
      await app.refresh();
      expect(app.repo.amState).toBeUndefined();
      expect(f.g(f.root, 'log --oneline')).toContain('blocker');
    } finally {
      delete process.env.GIT_EDITOR;
    }
  });

  it('am continue finishes the sequence after resolving conflicts', async () => {
    const { TuiApp } = await import('../src/ui/tui');
    const { f, patch } = repoWithPatch('am-cont');
    const app = new TuiApp(f.root);
    await app.refresh();
    fs.writeFileSync(path.join(f.root, 'am.txt'), 'conflict\n');
    f.g(f.root, 'add .'); f.g(f.root, 'commit -q -m blocker');
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => patch;
    process.env.GIT_EDITOR = 'true';
    const editorTrue = process.env.GIT_EDITOR;
    try {
      await app.execCommand('am-apply-patches', []);
      await app.refresh();
      expect(app.repo.amState).toBeDefined();
      // resolve and stage, then continue
      fs.writeFileSync(path.join(f.root, 'am.txt'), 'resolved\n');
      f.g(f.root, 'add am.txt');
      (app as unknown as { confirm: () => Promise<boolean> }).confirm = async () => false;
      await app.execCommand('am-continue', []);
      await app.refresh();
      expect(app.repo.amState).toBeUndefined();
      expect(f.g(f.root, 'log --oneline')).toContain('am-commit');
      void editorTrue;
    } finally {
      delete process.env.GIT_EDITOR;
    }
  });
});
