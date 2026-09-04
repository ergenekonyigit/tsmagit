// M5 · Miscellaneous: tag release dwim, notes refs/merge state, submodule
// machinery (file:// fixtures), sparse cone enforcement, bundle tracking
// tags, the wip ref machine ([MAP:wip]) and the M5 transient gating.
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { GitContext } from '../src/commands/context';
import * as tagOps from '../src/git/tag';
import * as notesOps from '../src/git/notes';
import * as submoduleOps from '../src/git/submodule';
import * as sparseOps from '../src/git/sparse';
import * as bundleOps from '../src/git/bundle';
import * as wipOps from '../src/git/wip';
import * as misc from '../src/commands/miscellaneous';
import * as clipboard from '../src/util/clipboard';
import { buildDispatch, TransientEnv } from '../src/transient/menus';

function tmp(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m5-${name}-`));
}

function makeRepo(name: string, commits = 1): string {
  const root = tmp(name);
  execSync(`git init -q ${root}`);
  const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
  for (let i = 0; i < commits; i++) {
    fs.writeFileSync(path.join(root, `f${i}.txt`), `one${i}\n`);
    g('add .');
    g(`commit -q -m c${i}`);
  }
  return root;
}

/** Superproject + one real module added over file:// (populated). */
function makeSubmoduleFixture(name: string): { root: string; modPath: string } {
  const base = tmp(name);
  const seed = path.join(base, 'seed');
  execSync(`git init -q ${seed}`);
  const gs = (a: string) => execSync(`git ${a}`, { cwd: seed, encoding: 'utf8' });
  gs('config user.email t@t.co');
  gs('config user.name Test');
  fs.writeFileSync(path.join(seed, 'm.txt'), 'mod\n');
  gs('add .');
  gs('commit -q -m mod');
  const root = path.join(base, 'super');
  makeRepoAt(root);
  execSync(
    `git -C ${root} -c protocol.file.allow=always submodule add -q file://${seed} mods/lib`,
    { stdio: 'ignore' });
  execSync(`git -C ${root} commit -q -m "add module"`);
  return { root, modPath: 'mods/lib' };
}

function makeRepoAt(root: string): void {
  execSync(`git init -q ${root}`);
  const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
  g('config user.email t@t.co');
  g('config user.name Test');
  fs.writeFileSync(path.join(root, 'base.txt'), 'base\n');
  g('add .');
  g('commit -q -m base');
}

/** Scripted MiscUi harness. */
class FakeUi implements misc.MiscUi {
  cusValue = 0;
  prompts: Array<{ prompt: string; def?: string; answer: string }> = [];
  picks: Array<{ prompt: string; items: string[]; answer?: string }> = [];
  confirms: Array<{ prompt?: string; pluralPrompt?: string; answer: boolean }> = [];
  said: string[] = [];
  streamed: string[][] = [];
  edited: string[][] = [];
  processViewOpened = 0;
  constructor(public answers: Record<string, string> = {}) {}
  cus(): number { return this.cusValue; }
  async prompt(text: string, def?: string): Promise<string> {
    this.prompts.push({ prompt: text, def });
    return this.answers[text] ?? '';
  }
  async pickFrom(items: string[], prompt: string): Promise<string | undefined> {
    this.picks.push({ prompt, items, answer: this.answers[prompt] });
    return this.answers[prompt];
  }
  async pickRef(p: string): Promise<string | undefined> { return this.answers[p]; }
  async pickRemote(p: string): Promise<string | undefined> { return this.answers[p]; }
  async confirm(prompt: string): Promise<boolean> {
    this.confirms.push({ prompt, answer: this.answers[`confirm:${prompt}`] === 'y' });
    return this.answers[`confirm:${prompt}`] === 'y';
  }
  async gatedConfirm(req: { prompt?: string; pluralPrompt?: string }): Promise<boolean> {
    this.confirms.push({ prompt: req.prompt, pluralPrompt: req.pluralPrompt, answer: true });
    return true;
  }
  say(msg: string): void { this.said.push(msg); }
  async streaming(args: string[]): Promise<number> { this.streamed.push(args); return 0; }
  async editor(args: string[]): Promise<number> { this.edited.push(args); return 0; }
  openProcessView(): void { this.processViewOpened++; }
  async openForeignRepoStatus(_root: string): Promise<void> {}
  fileAtPoint(): string | undefined { return undefined; }
  showTextBuffer(_title: string, _text: string): void {}
  /** ReleasePromptUi shape (read-string with initial input). */
  async readString(prompt: string, initial: string): Promise<string> {
    return this.prompt(prompt, initial);
  }
}

// ---------- Tagging ----------

describe('tag machinery: release dwim [lisp magit-tag.el]', () => {
  it('parses release tags and orders releases highest-first', () => {
    expect(tagOps.RELEASE_TAG_REGEXP.exec('v1.2.3')?.[2]).toBe('1.2.3');
    expect(tagOps.RELEASE_TAG_REGEXP.exec('release-2.0')?.[1]).toBe('release-');
    expect(tagOps.RELEASE_TAG_REGEXP.exec('notaversion')).toBeNull();
    // suffix weights: rc ranks below plain numbers of the same prefix
    expect(tagOps.versionListLess(tagOps.versionToList('1.3.0'), tagOps.versionToList('1.2.9'))).toBe(false);
    expect(tagOps.versionListLess(tagOps.versionToList('1.2.rc1'), tagOps.versionToList('1.2.0'))).toBe(true);
    expect(tagOps.versionListLess(tagOps.versionToList('1.2.3-rc1'), tagOps.versionToList('1.2.2'))).toBe(false);
    expect(tagOps.versionListLess(tagOps.versionToList('1.2.3-rc1'), tagOps.versionToList('1.2.3'))).toBe(true);
  });

  it('first release forces --edit and seeds from a Release-version subject', async () => {
    const root = makeRepo('rel-first');
    const ctx = new GitContext(root);
    ctx.run(['commit', '-q', '--amend', '-m', 'Release version 0.5.0']);
    const ui = new FakeUi({ 'Create first release tag: ': 'v0.5.0' });
    const proposal = await tagOps.proposeRelease(ctx, ['--annotate'], ui);
    expect(proposal?.forceEdit).toBe(true);
    expect(proposal?.tag).toBe('v0.5.0');
    // annotated first release proposes "<Repo basename> <version>"
    expect(proposal?.msg).toMatch(/^[A-Z].+ 0\.5\.0$/);
  });

  it('substitutes the new version into the previous tag message', async () => {
    const root = makeRepo('rel-subst');
    const ctx = new GitContext(root);
    execSync('git tag -a v1.2.3 -m "Release v1.2.3 of thing"', { cwd: root });
    const seen: Array<{ prompt: string; def?: string }> = [];
    const proposal = await tagOps.proposeRelease(ctx, ['--annotate'], {
      readString: async (prompt, initial) => {
        seen.push({ prompt, def: initial });
        return prompt.startsWith('Create release tag') ? 'v1.2.4' : 'vX';
      },
    });
    // initial input = highest existing tag, verbatim prompt wording
    expect(seen[0]).toEqual({ prompt: 'Create release tag (previous was v1.2.3): ', def: 'v1.2.3' });
    expect(proposal?.ver).toBe('1.2.4');
    expect(proposal?.msg).toBe('Release v1.2.4 of thing');
  });

  it('proposes an annotation for the local-user infix', async () => {
    const root = makeRepo('rel-local-user');
    const ctx = new GitContext(root);
    execSync('git tag -a v1.2.3 -m "Release v1.2.3 of thing"', { cwd: root });
    const proposal = await tagOps.proposeRelease(ctx, ['--local-user=alice'], {
      readString: async () => 'v1.2.4',
    });
    expect(proposal?.msg).toBe('Release v1.2.4 of thing');
  });

  it('hands signed tags to the editor', async () => {
    const root = makeRepo('tag-sign');
    const ctx = new GitContext(root);
    const ui = new FakeUi({ 'Create tag': 'signed', 'Place tag on': 'HEAD' });
    await misc.tagCreate(ctx, ui, ['--local-user=alice']);
    expect(ui.edited).toEqual([['tag', '--local-user=alice', 'signed', 'HEAD']]);
    expect(ui.streamed).toHaveLength(0);
  });

  it('prune sets are bidirectional against the remote', () => {
    const base = tmp('prune');
    const bare = path.join(base, 'remote.git');
    execSync(`git init -q --bare ${bare}`);
    const root = makeRepoAt2(path.join(base, 'work'));
    const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
    execSync(`git push -q file://${bare} master`, { cwd: root, stdio: 'ignore' });
    g('tag local-only');
    // a tag that exists only on the remote
    g('tag remote-only HEAD');
    execSync(`git push -q file://${bare} refs/tags/remote-only`, { cwd: root, stdio: 'ignore' });
    g('tag -d remote-only');
    const ctx = new GitContext(root);
    const sets = tagOps.pruneSets(ctx, `file://${bare}`);
    expect(typeof sets === 'string' ? '' : sets.localOnly).toContain('local-only');
    expect(typeof sets === 'string' ? [] : sets.remoteOnly).toContain('remote-only');
  });

  function makeRepoAt2(root: string): string {
    makeRepoAt(root);
    return root;
  }

  it('t k confirms multi-delete with the lisp plural wording', async () => {
    const root = makeRepo('tag-del');
    execSync('git tag one HEAD && git tag two HEAD', { cwd: root, shell: '/bin/bash' });
    const ctx = new GitContext(root);
    const ui = new FakeUi();
    await misc.tagDelete(ctx, ui, ['one', 'two']);
    expect(ui.confirms[0]?.pluralPrompt).toBe('Delete %d tags');
    expect(ctx.run(['tag', '-l']).stdout.trim().split('\n').filter(Boolean).sort()).toEqual([]);
  });
});

// ---------- Notes ----------

describe('notes machinery [lisp magit-notes.el]', () => {
  it('resolves the effective ref: override > core.notesRef > default', () => {
    const root = makeRepo('notes-ref');
    const ctx = new GitContext(root);
    expect(notesOps.notesRef(ctx)).toBe('refs/notes/commits');
    ctx.setConfig('core.notesRef', 'refs/notes/custom');
    expect(notesOps.notesRef(ctx)).toBe('refs/notes/custom');
    ctx.setConfig('core.notesRef', 'custom');
    expect(notesOps.notesRef(ctx)).toBe('refs/notes/custom');
    expect(notesOps.notesRef(ctx, 'other')).toBe('refs/notes/other');
    expect(notesOps.notesRef(ctx, 'refs/notes/x')).toBe('refs/notes/x');
  });

  it('mergingP detects a populated NOTES_MERGE_WORKTREE', () => {
    const root = makeRepo('notes-merge');
    const ctx = new GitContext(root);
    expect(notesOps.mergingP(ctx)).toBe(false);
    const dir = path.join(root, '.git', 'NOTES_MERGE_WORKTREE');
    fs.mkdirSync(dir);
    expect(notesOps.mergingP(ctx)).toBe(false); // empty dir
    fs.writeFileSync(path.join(dir, 'somehash'), 'conflict');
    expect(notesOps.mergingP(ctx)).toBe(true);
  });

  it('mergingP follows the linked worktree git path', () => {
    const root = makeRepo('notes-merge-linked');
    const linked = path.join(tmp('notes-merge-linked-tree'), 'tree');
    execSync(`git -C ${root} worktree add -q -b notes-linked ${linked}`);
    const ctx = new GitContext(linked);
    const dir = ctx.run(['rev-parse', '--git-path', 'NOTES_MERGE_WORKTREE']).stdout.trim();
    fs.mkdirSync(path.resolve(linked, dir), { recursive: true });
    fs.writeFileSync(path.join(path.resolve(linked, dir), 'conflict'), 'conflict');
    expect(notesOps.mergingP(ctx)).toBe(true);
  });

  it('multi-value displayRef saves round trip; empty unsets', () => {
    const root = makeRepo('notes-var');
    const ctx = new GitContext(root);
    notesOps.setVariable(ctx, 'notes.displayRef', ['a', 'refs/notes/b'], false);
    expect(notesOps.getVariable(ctx, 'notes.displayRef', false)).toEqual([
      'refs/notes/a', 'refs/notes/b',
    ]);
    notesOps.setVariable(ctx, 'notes.displayRef', [], false);
    expect(notesOps.getVariable(ctx, 'notes.displayRef', false)).toEqual([]);
  });

  it('prune dry-run opens the process surface and streams with the flag', async () => {
    const root = makeRepo('notes-prune');
    const ui = new FakeUi();
    await misc.notesPrune(new GitContext(root), ui, ['--dry-run']);
    expect(ui.processViewOpened).toBe(1);
    expect(ui.streamed).toEqual([['notes', 'prune', '--dry-run']]);
  });

  it('merge groups swap is driven by mergingP through the env', () => {
    const root = makeRepo('notes-swap');
    const env: TransientEnv = {
      mergeInProgress: false, rebaseInProgress: false, sequencerInProgress: false,
      amInProgress: false, bisectInProgress: false, pullOrFetch: false,
      notesMerging: true, wipMode: false, sparseEnabled: false,
    };
    const menus = buildDispatch(env);
    const notes = menus['notes']!;
    const visible = notes.groups.filter(g => !g.when || g.when());
    expect(visible.map(g => g.title)).toEqual([
      'Configure local settings', 'Configure global settings', 'Actions',
    ]);
    expect(visible[2]!.bindings.map(b => b.key)).toEqual(['c', 'a']);
  });
});

// ---------- Submodules ----------

describe('submodule machinery [lisp magit-submodule.el]', () => {
  it('parses .gitmodules and detects populated modules', () => {
    const { root } = makeSubmoduleFixture('sub-parse');
    const ctx = new GitContext(root);
    expect(submoduleOps.listModulePaths(ctx)).toEqual(['mods/lib']);
    expect(submoduleOps.populatedModules(ctx).map(m => m.path)).toEqual(['mods/lib']);
  });

  it('remove safety split flags dirty modules only', () => {
    const { root, modPath } = makeSubmoduleFixture('sub-dirty');
    const ctx = new GitContext(root);
    expect(submoduleOps.removeSafetySplit(ctx, [modPath]).dirty).toEqual([]);
    fs.appendFileSync(path.join(root, modPath, 'm.txt'), 'dirty\n');
    expect(submoduleOps.removeSafetySplit(ctx, [modPath])).toEqual({
      dirty: [modPath], clean: [],
    });
  });

  it('remove safety split includes dotfiles', () => {
    const { root, modPath } = makeSubmoduleFixture('sub-dotfile-dirty');
    const ctx = new GitContext(root);
    fs.writeFileSync(path.join(root, modPath, '.env'), 'secret=changed\n');
    expect(submoduleOps.removeSafetySplit(ctx, [modPath])).toEqual({
      dirty: [modPath], clean: [],
    });
  });

  it('bulk actions target resolved modules; C-u acts on all declared', async () => {
    const { root } = makeSubmoduleFixture('sub-bulk');
    const ctx = new GitContext(root);
    const ui = new FakeUi();
    ui.cusValue = 1; // C-u ⇒ all suitable, no prompt
    await misc.submoduleBulk(ctx, ui, 'synchronize', undefined, []);
    expect(ui.streamed[0]).toEqual(['submodule', 'sync', '--', 'mods/lib']);
    expect(ui.said).toEqual(['Synchronized']);
  });

  it('C-u overrides a point/region selection and filters to suitable modules', async () => {
    const { root, modPath } = makeSubmoduleFixture('sub-cus-selection');
    const ctx = new GitContext(root);
    const ui = new FakeUi();
    ui.cusValue = 1;
    await misc.submoduleBulk(ctx, ui, 'synchronize', ['not-a-module'], []);
    expect(ui.streamed[0]).toEqual(['submodule', 'sync', '--', modPath]);
    expect(ui.picks).toHaveLength(0);
  });

  it('keeps the submodule fetch action as its own fetch transient', () => {
    const env: TransientEnv = {
      mergeInProgress: false, rebaseInProgress: false, sequencerInProgress: false,
      amInProgress: false, bisectInProgress: false, pullOrFetch: false,
      notesMerging: false, wipMode: false, sparseEnabled: false,
    };
    const f = buildDispatch(env)['submodule']!.groups
      .flatMap(g => g.bindings).find(b => b.key === 'f');
    expect(f).toMatchObject({ kind: 'submenu', menu: 'fetch-modules' });
  });

  it('o k without --force omits dirty modules with the verbatim message', async () => {
    const { root, modPath } = makeSubmoduleFixture('sub-remove');
    const ctx = new GitContext(root);
    fs.appendFileSync(path.join(root, modPath, 'm.txt'), 'dirty\n');
    const ui = new FakeUi();
    ui.cusValue = 1;
    await misc.submoduleRemove(ctx, ui, [modPath], []);
    expect(ui.said[0]).toBe(`Omitting module ${modPath}, it has uncommitted changes`);
    // untouched: module still registered
    expect(submoduleOps.listModulePaths(ctx)).toEqual([modPath]);
  });

  it('o k removes clean modules and never touches gitdirs without C-u', async () => {
    const { root, modPath } = makeSubmoduleFixture('sub-clean');
    const ctx = new GitContext(root);
    const gitdirBefore = submoduleOps.moduleGitdir(ctx, modPath);
    expect(gitdirBefore).toBeTruthy();
    const ui = new FakeUi();
    await misc.submoduleRemove(ctx, ui, [modPath], []);
    expect(fs.existsSync(path.join(root, modPath))).toBe(false);
    // gitdir survives (C-u not pressed)
    expect(fs.existsSync(gitdirBefore!)).toBe(true);
  });

  it('o k moves the C-u gitdir to Trash when configured', async () => {
    const { root, modPath } = makeSubmoduleFixture('sub-trash');
    const ctx = new GitContext(root);
    const gitdirBefore = submoduleOps.moduleGitdir(ctx, modPath)!;
    const trashHome = tmp('sub-trash-home');
    const previousTrashHome = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = trashHome;
    try {
      ctx.setConfig('tsmagit.delete-to-trash', 't');
      const ui = new FakeUi();
      ui.cusValue = 1;
      await misc.submoduleRemove(ctx, ui, [modPath], []);
      expect(fs.existsSync(gitdirBefore)).toBe(false);
      expect(fs.readdirSync(path.join(trashHome, 'Trash', 'files'))).toHaveLength(1);
    } finally {
      if (previousTrashHome === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previousTrashHome;
    }
  });
});

// ---------- Sparse checkouts ----------

describe('sparse checkout machinery (cone mandatory) [lisp]', () => {
  it('auto-enable reproduces the lisp error on non-cone repos', () => {
    const root = makeRepo('sparse-noncone');
    const ctx = new GitContext(root);
    ctx.setConfig('core.sparsecheckout', 'true');
    expect(() => sparseOps.autoEnable(ctx))
      .toThrow("Magit's sparse checkout functionality requires cone mode");
  });

  it('enable → set → list → disable cycle works in cone mode', () => {
    const root = makeRepo('sparse-cycle');
    execSync('mkdir -p docs/deep src', { cwd: root });
    execSync('touch docs/a.md docs/deep/b.md src/c.ts', { cwd: root });
    const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
    g('add .'); g('commit -q -m tree');
    const ctx = new GitContext(root);
    expect(sparseOps.enabledP(ctx)).toBe(false);
    sparseOps.autoEnable(ctx);
    expect(sparseOps.enabledP(ctx)).toBe(true);
    expect(sparseOps.coneP(ctx)).toBe(true);
    ctx.runChecked(['sparse-checkout', 'set', 'docs']);
    expect(sparseOps.includedDirectories(ctx)).toEqual(['docs/']);
    expect(sparseOps.addableDirectories(ctx)).toContain('src');
    expect(sparseOps.addableDirectories(ctx)).not.toContain('docs');
    ctx.runChecked(['sparse-checkout', 'disable']);
    expect(sparseOps.enabledP(ctx)).toBe(false);
  });
});

// ---------- Bundle ----------

describe('bundle machinery [lisp magit-bundle.el]', () => {
  function fixture(name: string) {
    const base = tmp(name);
    const bare = path.join(base, 'origin.git');
    execSync(`git init -q --bare ${bare}`);
    const root = path.join(base, 'work');
    makeRepoAt(root);
    execSync(`git push -q file://${bare} master`, { cwd: root, stdio: 'ignore' });
    return { root, bare };
  }

  it('creates, verifies and lists heads of a bundle', () => {
    const { root } = fixture('bundle-basic');
    const ctx = new GitContext(root);
    const r = bundleOps.runBundle(ctx, 'create', path.join(root, 'repo.bundle'), ['master'], []);
    expect(r.code).toBe(0);
    expect(bundleOps.runBundle(ctx, 'verify', path.join(root, 'repo.bundle'), [], []).code).toBe(0);
    const heads = bundleOps.runBundle(ctx, 'list-heads', path.join(root, 'repo.bundle'), [], []);
    expect(heads.stdout).toContain('refs/heads/master');
  });

  it('tracking metadata format/parse round trips through the marker', () => {
    const meta = { file: 'r.bundle', branch: 'master', refs: ['HEAD', 'extra'], args: ['--all'] };
    const msg = bundleOps.formatTrackingMeta(meta);
    expect(msg.startsWith(';; git-bundle tracking\n')).toBe(true);
    expect(bundleOps.parseTrackingMeta(msg)).toEqual(meta);
    const properAlist = [
      ';; git-bundle tracking',
      '((file "r.bundle") (branch "master") (refs "HEAD" "extra") (args "--all"))',
    ].join('\n');
    expect(bundleOps.parseTrackingMeta(properAlist)).toEqual(meta);
    expect(bundleOps.isTrackingMessage('plain tag msg')).toBe(false);
    expect(bundleOps.parseTrackingMeta('plain')).toBeUndefined();
  });

  it('tracked bundle update recreates from tag..branch and preserves the message', () => {
    const { root, bare } = fixture('bundle-tracked');
    const ctx = new GitContext(root);
    // second commit so tag..branch has a range
    fs.appendFileSync(path.join(root, 'base.txt'), 'more\n');
    ctx.runChecked(['commit', '-aqm', 'second']);
    execSync(`git push -q file://${bare} master`, { cwd: root, stdio: 'ignore' });
    // create tracked bundle
    const file = path.join(root, 'tracked.bundle');
    expect(bundleOps.runBundle(ctx, 'create', file, ['master'], []).code).toBe(0);
    const meta = { file, branch: 'master', refs: [], args: [] };
    ctx.runChecked(['tag', '--force', 'bundle-track', 'master', '-m', bundleOps.formatTrackingMeta(meta)]);
    // advance master beyond the tag
    fs.appendFileSync(path.join(root, 'base.txt'), 'even more\n');
    ctx.runChecked(['commit', '-aqm', 'third']);
    execSync(`git push -q file://${bare} master`, { cwd: root, stdio: 'ignore' });
    // update flow (as the command does): recreate + retag preserving message
    const original = bundleOps.tagMessage(ctx, 'bundle-track')!;
    const parsed = bundleOps.readTrackingMeta(ctx, 'bundle-track')!;
    expect(parsed.file).toBe(file);
    const range = `bundle-track..${parsed.branch}`;
    expect(bundleOps.runBundle(ctx, 'create', parsed.file, [range, ...parsed.refs], parsed.args).code).toBe(0);
    ctx.runChecked(['tag', '--force', 'bundle-track', parsed.branch, '-m', original]);
    expect(bundleOps.tagMessage(ctx, 'bundle-track')).toBe(original);
    // recreated bundle contains the NEW tip
    const heads = bundleOps.runBundle(ctx, 'list-heads', file, [], []);
    expect(heads.stdout.split('\n')[0]?.slice(0, 40))
      .toBe(ctx.revParse('master')!.slice(0, 40));
  });
});

// ---------- Wip modes ([MAP:wip]) ----------

describe('wip machinery [lisp magit-wip.el]', () => {
  it('does nothing before the first commit', () => {
    const root = tmp('wip-empty');
    execSync(`git init -q ${root}`);
    const ctx = new GitContext(root);
    expect(wipOps.headRef(ctx)).toBeUndefined();
    wipOps.wipCommitExplicit(ctx);
    expect(ctx.run(['for-each-ref', 'refs/wip']).stdout.trim()).toBe('');
  });

  it('never includes untracked files and skips no-op snapshots', () => {
    const root = makeRepo('wip-untracked', 1);
    const ctx = new GitContext(root);
    fs.writeFileSync(path.join(root, 'untracked.txt'), 'nope\n');
    wipOps.wipCommitExplicit(ctx);
    // [lisp] the fork-point change creates ONLY the boundary marker; no
    // snapshot commit follows because the trees are identical
    const wtip = ctx.run(['rev-parse', 'refs/wip/wtree/refs/heads/master']).stdout.trim();
    expect(wtip).not.toBe('');
    expect(ctx.run(['log', '--format=%s', '-1', wtip]).stdout.trim())
      .toBe('start autosaving worktree');
    // dirtying a TRACKED file produces the actual snapshot on top
    fs.appendFileSync(path.join(root, 'f0.txt'), 'change\n');
    wipOps.wipCommitExplicit(ctx);
    const refs = ctx.run(['for-each-ref', '--format=%(refname)', 'refs/wip']).stdout;
    expect(refs).toContain('refs/wip/index/');
    expect(refs).toContain('refs/wip/wtree/');
    expect(refs).toContain('refs/wip/index/refs/heads/master');
    const subjects = ctx.run(['log', '--format=%s', 'refs/wip/wtree/refs/heads/master']).stdout;
    expect(subjects).toContain('wip-save tracked files');
  });

  it('filters untracked paths from explicit file snapshots', () => {
    const root = makeRepo('wip-explicit-untracked', 1);
    const ctx = new GitContext(root);
    fs.appendFileSync(path.join(root, 'f0.txt'), 'tracked change\n');
    fs.writeFileSync(path.join(root, 'untracked.txt'), 'must not enter WIP\n');
    wipOps.wipCommit(ctx, { files: ['f0.txt', 'untracked.txt'] });
    const wtip = ctx.revParse('refs/wip/wtree/refs/heads/master');
    expect(wtip).toBeTruthy();
    const files = ctx.run(['ls-tree', '-r', '--name-only', wtip!]).stdout;
    expect(files).toContain('f0.txt');
    expect(files).not.toContain('untracked.txt');
  });

  it('snapshots accumulate and follow the branch name when switching', () => {
    const root = makeRepo('wip-follow', 1);
    const ctx = new GitContext(root);
    ctx.runChecked(['checkout', '-b', 'feature']);
    fs.appendFileSync(path.join(root, 'f0.txt'), 'wip1\n');
    wipOps.wipCommitExplicit(ctx);
    fs.appendFileSync(path.join(root, 'f0.txt'), 'wip2\n');
    wipOps.wipCommitExplicit(ctx);
    const count = ctx.run(['rev-list', '--count', 'refs/wip/wtree/refs/heads/feature']).stdout.trim();
    // boundary restart commit + two snapshots
    expect(Number(count)).toBeGreaterThanOrEqual(2);
    // switch branch ⇒ next snapshot lands on the other branchref
    ctx.runChecked(['checkout', 'master']);
    fs.appendFileSync(path.join(root, 'f0.txt'), 'on-master\n');
    wipOps.wipCommitExplicit(ctx);
    const refs = ctx.run(['for-each-ref', '--format=%(refname)', 'refs/wip/wtree']).stdout;
    expect(refs).toContain('refs/wip/wtree/refs/heads/master');
  });

  it('places the temporary index in a linked worktree git path', () => {
    const root = makeRepo('wip-linked-main', 1);
    const linked = path.join(tmp('wip-linked-tree'), 'tree');
    execSync(`git -C ${root} worktree add -q -b linked ${linked}`);
    const ctx = new GitContext(linked);
    fs.appendFileSync(path.join(linked, 'f0.txt'), 'linked change\n');
    wipOps.wipCommitExplicit(ctx);
    expect(ctx.run(['for-each-ref', '--format=%(refname)', 'refs/wip/wtree']).stdout)
      .toContain('refs/wip/wtree/refs/heads/linked');
    const tempIndex = ctx.run(['rev-parse', '--git-path', 'tsmagit-wip-index']).stdout.trim();
    expect(fs.existsSync(path.resolve(linked, tempIndex))).toBe(false);
  });

  it('merge-branch off: advancing the branch marks a restart boundary', () => {
    const root = makeRepo('wip-restart', 1);
    const ctx = new GitContext(root);
    fs.appendFileSync(path.join(root, 'f0.txt'), 'wip\n');
    wipOps.wipCommitExplicit(ctx);
    // advance the real branch
    ctx.runChecked(['commit', '-aqm', 'real work']);
    fs.appendFileSync(path.join(root, 'f0.txt'), 'wip after\n');
    wipOps.wipCommitExplicit(ctx);
    const log = ctx.run(['log', '--format=%s', 'refs/wip/index/refs/heads/master']).stdout;
    expect(log).toContain('start autosaving index');
  });

  it('merge-branch on: branch merges into the wip ref instead', () => {
    const root = makeRepo('wip-merge', 1);
    const ctx = new GitContext(root);
    ctx.setConfig('tsmagit.wip-merge-branch', 't');
    fs.appendFileSync(path.join(root, 'f0.txt'), 'wip\n');
    wipOps.wipCommitExplicit(ctx);
    ctx.runChecked(['commit', '-aqm', 'real work']);
    fs.appendFileSync(path.join(root, 'f0.txt'), 'wip after\n');
    wipOps.wipCommitExplicit(ctx);
    const log = ctx.run(['log', '--format=%s', 'refs/wip/index/refs/heads/master']).stdout;
    expect(log).toMatch(/merge refs\/heads\/master into index/);
  });

  it('trigger registry matches [MAP:wip] exactly', () => {
    for (const t of ['discard-lines', 'reverse', 'reset-hard', 'unstage-all'] as const) {
      expect(wipOps.PRE_DESTRUCTIVE_TASKS).toContain(t as never);
    }
    for (const t of ['apply', 'stage', 'stage-all'] as const) {
      expect(wipOps.POST_APPLY_TASKS).toContain(t as never);
    }
  });

  it('snapshot helper is inert while the mode is off', () => {
    const root = makeRepo('wip-off', 1);
    const ctx = new GitContext(root);
    fs.appendFileSync(path.join(root, 'f0.txt'), 'x\n');
    misc.wipSnapshot(ctx, 'discard-file');
    expect(ctx.run(['for-each-ref', 'refs/wip']).stdout.trim()).toBe('');
    wipOps.setEnabled(ctx, true);
    misc.wipSnapshot(ctx, 'discard-file');
    expect(ctx.run(['for-each-ref', 'refs/wip']).stdout).toContain('refs/wip/index/');
  });
});

// ---------- Transient gating ([MAP:transient]) ----------

describe('M5 popup predicate surface', () => {
  const baseEnv: TransientEnv = {
    mergeInProgress: false, rebaseInProgress: false, sequencerInProgress: false,
    amInProgress: false, bisectInProgress: false, pullOrFetch: false,
    notesMerging: false, wipMode: false, sparseEnabled: false,
  };

  it('sparse suffixes gate on the enabled state; -i only while disabled', () => {
    const disabled = buildDispatch({ ...baseEnv, sparseEnabled: false })['sparse']!;
    const enabled = buildDispatch({ ...baseEnv, sparseEnabled: true })['sparse']!;
    const vis = (menu: ReturnType<typeof buildDispatch>['sparse']) =>
      (menu!.groups.filter(g => !g.when || g.when())
        .flatMap(g => g.bindings)
        .filter(b => !b.when || b.when()).map(b => b.key));
    expect(vis(disabled)).toEqual(['-i', 'e', 's', 'a']);
    expect(vis(enabled)).toEqual(['d', 'r', 's', 'a']);
  });

  it('Wiplog group appears in the log popup only while wip mode is on', () => {
    const off = buildDispatch({ ...baseEnv })['log']!;
    const on = buildDispatch({ ...baseEnv, wipMode: true })['log']!;
    const titles = (menu: typeof off) =>
      menu.groups.filter(g => !g.when || g.when()).map(g => g.title ?? '');
    expect(titles(off)).not.toContain('Wiplog');
    const wiplog = on.groups.find(g => g.title === 'Wiplog')!;
    expect(wiplog.bindings.map(b => b.key)).toEqual(['i', 'w', 'G']);
  });

  it('dispatch carries the port-added R bundle and J display entries', () => {
    const dispatch = buildDispatch(baseEnv)['dispatch']!;
    const keys = dispatch.groups.flatMap(g => g.bindings.map(b => b.key));
    expect(keys).toContain('J');
    expect(keys).toContain('R');
    const bundle = buildDispatch(baseEnv)['bundle']!;
    expect(bundle.groups[0]!.bindings.map(b => b.key)).toEqual(['c', 'v', 'l']);
  });
});

// ---------- Clipboard ([MAP:clipboard]) ----------

describe('OSC52 clipboard util', () => {
  it('encodes base64 payloads into the OSC52 sequence', () => {
    delete process.env.TMUX;
    const seq = clipboard.osc52('abc');
    expect(seq).toBe('\x1b]52;c;' + Buffer.from('abc').toString('base64') + '\x07');
  });

  it('wraps in tmux passthrough with ESC doubling inside $TMUX', () => {
    process.env.TMUX = '/tmp/tmux-0/default,0,0';
    const seq = clipboard.osc52('hi');
    delete process.env.TMUX;
    expect(seq.startsWith('\x1bPtmux;\x1b\x1b]52;c;')).toBe(true);
    expect(seq.endsWith('\x1b\\')).toBe(true);
    // the wrapped OSC's single ESC, doubled = 2
    const inner = seq.slice('\x1bPtmux;'.length, -'\x1b\\'.length);
    expect((inner.match(/\x1b/g) ?? []).length).toBe(2);
  });

  it('writeClipboard respects the toggle', () => {
    const root = makeRepo('clip-toggle', 1);
    const ctx = new GitContext(root);
    expect(clipboard.enabled(ctx)).toBe(true);
    ctx.setConfig('tsmagit.clipboard-osc52', 'nil');
    expect(clipboard.enabled(ctx)).toBe(false);
  });
});

// ---------- Worktree plan ----------

describe('worktree plan [lisp magit-worktree.el]', () => {
  it('refuses to delete or move the primary tree', () => {
    const root = makeRepo('wt-plan', 1);
    const ctx = new GitContext(root);
    const primary = misc.listWorktrees(ctx)[0]!;
    expect(() => misc.worktreeDeletePlan(ctx, primary, false))
      .toThrow(/would delete the shared .git directory/);
  });

  it('errors on locked worktrees with the reason included', () => {
    const root = makeRepo('wt-lock', 1);
    const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
    g('branch wtbranch');
    const wtDir = path.join(tmp('wt-lock-target'), 'linked');
    g(`worktree add ${wtDir} wtbranch`);
    g(`worktree lock --reason testing ${wtDir}`);
    const ctx = new GitContext(root);
    const entry = misc.listWorktrees(ctx).find(w => w.path === wtDir)!;
    expect(entry.locked).toBe('testing');
    expect(() => misc.worktreeDeletePlan(ctx, entry, false))
      .toThrow('Cannot delete locked');
  });

  it('delete prompt appends the dirty clause and honors the trash verb', () => {
    const root = makeRepo('wt-dirty', 1);
    const g = (a: string) => execSync(`git ${a}`, { cwd: root, encoding: 'utf8' });
    g('branch wtbranch');
    const wtDir = path.join(tmp('wt-dirty-target'), 'linked');
    g(`worktree add ${wtDir} wtbranch`);
    const ctx = new GitContext(root);
    const entry = misc.listWorktrees(ctx).find(w => w.path === wtDir)!;
    const clean = misc.worktreeDeletePlan(ctx, entry, false)!;
    expect(clean.prompt).not.toContain('despite uncommitted changes');
    expect(clean.verb).toBe('Delete');
    const dirty = misc.worktreeDeletePlan(ctx, entry, true)!;
    expect(dirty.prompt).toContain(' despite uncommitted changes');
    ctx.setConfig('tsmagit.delete-to-trash', 't');
    expect(misc.worktreeDeletePlan(ctx, entry, true)!.verb).toBe('Trash');
  });

  it('porcelain list parses branch/detached/locked fields in order', () => {
    const root = makeRepo('wt-list', 1);
    const ctx = new GitContext(root);
    const wts = misc.listWorktrees(ctx);
    expect(wts.length).toBe(1);
    expect(wts[0]!.path).toBe(root);
    expect(wts[0]!.branch).toBe('refs/heads/master');
    expect(wts[0]!.detached).toBe(false);
  });

  it('refuses to move the primary worktree of a bare repository', async () => {
    const root = tmp('wt-bare-primary');
    execSync(`git init -q --bare ${root}`);
    const ctx = new GitContext(root);
    await expect(misc.worktreeMove(ctx, new FakeUi(), root, path.join(root, 'moved'), root))
      .rejects.toThrow('main working tree');
  });

  it('reports the actual nested destination when moving into an existing directory', async () => {
    const root = makeRepo('wt-existing-dest', 1);
    execSync('git branch wtbranch', { cwd: root });
    const source = path.join(tmp('wt-existing-source'), 'linked');
    execSync(`git worktree add -q ${source} wtbranch`, { cwd: root });
    const destination = tmp('wt-existing-destination');
    const ctx = new GitContext(root);
    const ui = new FakeUi();
    ui.streaming = async (args, cwd) => ctx.run(args, undefined, { cwd }).code;
    await misc.worktreeMove(ctx, ui, source, destination, root);
    expect(misc.listWorktrees(ctx).map(w => w.path)).toContain(path.join(destination, 'linked'));
  });

  it('runs commands from a foreign status view in that repository', async () => {
    const root = makeRepo('wt-foreign-context', 1);
    execSync('git branch wtbranch', { cwd: root });
    const linked = path.join(tmp('wt-foreign-context-tree'), 'linked');
    execSync(`git worktree add -q ${linked} wtbranch`, { cwd: root });
    fs.appendFileSync(path.join(linked, 'f0.txt'), 'foreign change\n');
    const { TuiApp } = await import('../src/ui/tui');
    const app = new TuiApp(root);
    await app.refresh();
    await app.openForeignRepoStatus(linked);
    await app.execCommand('stage-all', []);
    expect(execSync('git diff --cached --name-only', { cwd: linked, encoding: 'utf8' })).toContain('f0.txt');
  });
});

describe('blob viewer index objects [MAP:visit]', () => {
  it('reads a staged blob using Git\'s :path object spelling', async () => {
    const root = makeRepo('blob-index', 1);
    const ctx = new GitContext(root);
    fs.writeFileSync(path.join(root, 'f0.txt'), 'staged\n');
    ctx.runChecked(['add', 'f0.txt']);
    const { TuiApp } = await import('../src/ui/tui');
    const app = new TuiApp(root);
    await app.refresh();
    app.openBlob(':f0.txt', 'f0.txt');
    expect(app.buffer.rows.map(r => r.text).join('')).toContain('staged');
  });
});

// ---------- Prompt replace-on-first-key (issue 16 #7) ----------

describe('prefilled prompt semantics', () => {
  it('first typed key replaces the prefill; later keys append; RET accepts', async () => {
    const root = makeRepo('prompt-rofk', 1);
    const { TuiApp } = await import('../src/ui/tui');
    const app = new TuiApp(root);
    await app.refresh();
    const p = app.prompt('Tag', 'v1.2.3');
    // let the overlay register
    await new Promise(r => setTimeout(r, 0));
    app.handlePromptKey('4');
    expect((app.overlay as unknown as { buffer: string }).buffer).toBe('4');
    app.handlePromptKey('2');
    expect((app.overlay as unknown as { buffer: string }).buffer).toBe('42');
    app.handlePromptKey('RET');
    await expect(p).resolves.toBe('42');
  });
});

// ---------- TUI wiring locks ----------

describe('M5 TUI wiring', () => {
  it('> opens the sparse popup and its actions dispatch', async () => {
    const root = makeRepo('wire-sparse', 1);
    const { TuiApp } = await import('../src/ui/tui');
    const app = new TuiApp(root);
    await app.refresh();
    app.handleKey('>');
    expect(app.transient.active).toBe(true);
    expect(app.transient.currentName).toBe('sparse');
    // dispatch e → sparse-enable streams `sparse-checkout init --cone`
    const streamed: string[][] = [];
    (app as unknown as { runStreaming: (p: unknown, args: string[]) => Promise<number> })
      .runStreaming = async (_p: unknown, args: string[]) => { streamed.push(args); return 0; };
    await app.handleKey('e');
    expect(streamed[0]).toEqual(['sparse-checkout', 'init', '--cone']);
  });

  it('-i is only togglable while sparse is disabled (predicate gate)', async () => {
    const root = makeRepo('wire-sparse-i', 1);
    const { TuiApp } = await import('../src/ui/tui');
    const app = new TuiApp(root);
    await app.refresh();
    ctxOf(app).run(['config', 'core.sparsecheckout', 'true']);
    app.handleKey('>');
    const rendered = app.transient.renderMenuLines().join('\n');
    expect(rendered).not.toContain('-i');
    expect(rendered).toContain('Disable');
    function ctxOf(a: unknown): GitContext { return (a as { ctx: GitContext }).ctx; }
  });

  it('C-w on a commit line copies and pushes the revision stack', async () => {
    const root = makeRepo('wire-copy', 1);
    const { TuiApp } = await import('../src/ui/tui');
    const app = new TuiApp(root);
    await app.refresh();
    // land on a recent-commits line in the status hub
    const buf = (app as unknown as { views: { status: import('../src/ui/bufferModel').MagitBuffer } }).views.status;
    const idx = buf.rows.findIndex(r => /\b[0-9a-f]{7}\b/.test(r.text));
    expect(idx).toBeGreaterThanOrEqual(0);
    buf.cursor = idx;
    ctxSet(app).setConfig('tsmagit.clipboard-osc52', 'nil'); // silence stdout writes
    await app.handleKey('C-w');
    const stack = (app as unknown as { revisionStack: Array<{ rev: string }> }).revisionStack;
    expect(stack.length).toBe(1);
    // toggle was set to nil ⇒ copy disabled, but stack push still happened
    expect((app as unknown as { statusMessage: string }).statusMessage).toContain('Copy disabled');
    function ctxSet(a: unknown): GitContext { return (a as { ctx: GitContext }).ctx; }
  });
});
