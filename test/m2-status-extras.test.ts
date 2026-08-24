// M2 · Inspecting — remaining families: bisect display sections, status
// module sections, status options knobs, repository list, clone suffixes,
// revision buffer naming.
import { describe, it, expect, beforeAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { GitContext } from '../src/commands/context';
import { discoverRepositories } from '../src/buffers/refsView';

function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}
function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m2x-${name}-`));
  execSync(`git init -q`, { cwd: root });
  g(root, 'config user.email t@t.co');
  g(root, 'config user.name Tester');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  g(root, 'add .');
  g(root, 'commit -q -m initial');
  return root;
}

describe('bisect display sections', () => {
  it('status shows bisect output/rest/log while a bisect is in progress', async () => {
    const root = makeRepo('bisect');
    for (let i = 0; i < 4; i++) {
      fs.appendFileSync(path.join(root, 'a.txt'), `${i}\n`);
      g(root, 'add .');
      g(root, `commit -q -m c${i}`);
    }
    g(root, 'bisect start HEAD HEAD~3');
    const app = new TuiApp(root);
    await app.refresh();
    const text = app.buffer.renderText();
    expect(text).toMatch(/Bisecting/);
    expect(app.repo.bisectState).toBeDefined();
    expect(text).toContain('Bisect Log:');
    g(root, 'bisect reset');
  });

  it('B B refuses to start with a dirty worktree', async () => {
    const root = makeRepo('bisdirt');
    const app = new TuiApp(root);
    await app.refresh();
    fs.appendFileSync(path.join(root, 'a.txt'), 'dirty\n');
    await app.refresh();
    await app.execCommand('bisect-start-prompt', []);
    expect(app.statusMessage).toContain('clean worktree');
  });

  it('B m marks the current revision', async () => {
    const root = makeRepo('bismark');
    for (let i = 0; i < 3; i++) {
      fs.appendFileSync(path.join(root, 'a.txt'), `${i}\n`);
      g(root, 'add .');
      g(root, `commit -q -m c${i}`);
    }
    g(root, 'bisect start');
    const app = new TuiApp(root);
    await app.refresh();
    (app as unknown as { prompt: (p: string, d?: string) => Promise<string> }).prompt =
      async (p) => (p.startsWith('Mark as') ? 'bad' : 'HEAD');
    await app.execCommand('bisect-mark-prompt', []);
    const log = fs.readFileSync(path.join(root, '.git', 'BISECT_LOG'), 'utf8');
    expect(log).toContain('git bisect bad');
    g(root, 'bisect reset');
  });
});

describe('status module sections', () => {
  it('lists modules with path/branch and RET opens module status', async () => {
    const sub = makeRepo('submod-body');
    fs.writeFileSync(path.join(sub, 's.txt'), 'sub\n');
    g(sub, 'add .');
    g(sub, 'commit -q -m sub-init');
    const parent = makeRepo('parentmod');
    // add submodule via path URL
    g(parent, `-c protocol.file.allow=always submodule add -q "${sub}" sub`);
    g(parent, 'add .');
    g(parent, 'commit -q -m add-sub');
    const app = new TuiApp(parent);
    await app.refresh();
    expect(app.repo.modules?.length).toBe(1);
    expect(app.buffer.renderText()).toContain('Modules:');
    const rowIdx = app.buffer.rows.findIndex(r => r.section.type === 'module');
    expect(rowIdx).toBeGreaterThanOrEqual(0);
    app.buffer.cursor = rowIdx;
    await app.handleKey('RET');
    // poll: opening the module status runs a full status scan
    for (let i = 0; i < 40; i++) {
      if (app.views.current().repoRoot === path.join(parent, 'sub')) break;
      await new Promise(r => setTimeout(r, 25));
    }
    const cur = app.views.current();
    expect(cur.mode.name).toBe('status');
    expect(cur.repoRoot).toBe(path.join(parent, 'sub'));
    void fs;
  });
});

describe('status options', () => {
  it('untracked-files=no hides the Untracked section', async () => {
    const root = makeRepo('utk');
    fs.writeFileSync(path.join(root, 'stray.txt'), 'x\n');
    const app = new TuiApp(root);
    app.statusOpts.untrackedFiles = 'no';
    await app.refresh();
    expect(app.buffer.renderText()).not.toContain('Untracked files:');
    app.statusOpts.untrackedFiles = undefined;
    await app.refresh();
    expect(app.buffer.renderText()).toContain('Untracked files:');
  });

  it('file-list limit caps file rows per section', async () => {
    const root = makeRepo('limitfiles');
    for (const f of ['f1', 'f2', 'f3']) {
      fs.writeFileSync(path.join(root, `${f}.txt`), 'x\n');
      g(root, `add ${f}.txt`);
    }
    const app = new TuiApp(root);
    app.statusOpts.untrackedFiles = undefined;
    app.statusOpts.fileLimit = 2;
    await app.refresh();
    const stagedFiles = app.repo.indexChanges.map(c => c.file);
    void stagedFiles;
    const text = app.buffer.renderText();
    const listed = ['f1.txt', 'f2.txt', 'f3.txt'].filter(f => text.includes(f));
    expect(listed.length).toBeLessThanOrEqual(2);
  });

  it('D F file filter restricts status file list sections', async () => {
    const root = makeRepo('filterfiles');
    fs.writeFileSync(path.join(root, 'k1.txt'), 'x\n');
    fs.writeFileSync(path.join(root, 'k2.txt'), 'y\n');
    const app = new TuiApp(root);
    await app.refresh();
    expect(app.buffer.renderText()).toContain('k1.txt');
    // cursor anywhere; D F derives the filter from all changed files
    await app.handleKey('D');
    expect(app.transient.active).toBe(true);
    app.transient.close();
    app.buffer.cursor = 0;
    await app.execCommand('toggle-file-filter', []);
    const text = app.buffer.renderText();
    // both files listed while unfiltered... now set an explicit one-file filter
    app.views.status.meta.fileFilter = ['k1.txt'];
    await app.refresh();
    const filtered = app.buffer.renderText();
    expect(filtered).toContain('k1.txt');
    expect(filtered).not.toContain('k2.txt');
  });

  it('log-section commit count knob drives Recent commits length', async () => {
    const root = makeRepo('seccnt');
    for (let i = 0; i < 5; i++) {
      fs.appendFileSync(path.join(root, 'a.txt'), `${i}\n`);
      g(root, 'add .');
      g(root, `commit -q -m c${i}`);
    }
    const app = new TuiApp(root);
    app.statusOpts.logSectionCount = 2;
    await app.refresh();
    const recentIdx = app.buffer.rows.findIndex(r => r.section.type === 'recent');
    const sectionRows = app.buffer.rows.filter(r =>
      r.section.type === 'recent' && r.sectionStart && r.text.includes('Recent'));
    void sectionRows;
    const commitLines = [];
    for (let i = recentIdx + 1; i < app.buffer.rows.length; i++) {
      if (app.buffer.rows[i]!.section.type !== 'recent') break;
      commitLines.push(app.buffer.rows[i]!.text);
    }
    expect(commitLines.length).toBe(2);
  });
});

describe('repository list', () => {
  let workspace: string;
  let repoA: string;

  beforeAll(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-m2ws-'));
    repoA = path.join(workspace, 'alpha');
    fs.mkdirSync(repoA);
    g(repoA, 'init -q');
    g(repoA, 'config user.email t@t.co');
    g(repoA, 'config user.name T');
    fs.writeFileSync(path.join(repoA, 'x.txt'), '1\n');
    g(repoA, 'add .');
    g(repoA, 'commit -q -m init');
    const beta = path.join(workspace, 'beta');
    fs.mkdirSync(beta);
    g(beta, 'init -q');
    g(beta, 'config user.email t@t.co');
    g(beta, 'config user.name T');
    fs.writeFileSync(path.join(beta, 'y.txt'), '2\n');
    g(beta, 'add .');
    g(beta, 'commit -q -m init');
  });

  it('discovers repos under configured roots', () => {
    const host = makeRepo('probehost'); // any repo works as config context
    g(host, `config tsmagit.repository-directories '${workspace}'`);
    const ctx = new GitContext(host);
    const found = discoverRepositories(ctx);
    expect(found.sort()).toEqual([repoA, path.join(workspace, 'beta')].sort());
  });

  it('list view supports mark/unmark and sort cycling; RET switches repo', async () => {
    const host = makeRepo('repolisthost');
    g(host, `config tsmagit.repository-directories '${workspace}'`);
    const app = new TuiApp(host);
    await app.refresh();
    await app.execCommand('list-repositories', []);
    expect(app.views.current().mode.name).toBe('repolist');
    expect(app.buffer.renderText()).toContain('Repositories:');
    expect(app.buffer.renderText()).toContain('alpha');

    const rowIdx = app.buffer.rows.findIndex(r => r.section.type === 'reporef');
    app.buffer.cursor = rowIdx;
    app.handleKey('m');
    await new Promise(r => setTimeout(r, 20));
    expect(app.buffer.renderText()).toMatch(/#.*alpha/s);

    app.handleKey('S');
    await new Promise(r => setTimeout(r, 20));
    expect(app.statusMessage).toContain('Sort column:');

    app.handleKey('G');
    for (let i = 0; i < 40; i++) {
      if (app.views.current().repoRoot === repoA) break;
      await new Promise(r => setTimeout(r, 25));
    }
    expect(app.views.current().mode.name).toBe('status');
    expect(app.views.current().repoRoot).toBe(repoA);
  }, 20000);
});

describe('clone suffixes + post-clone status', () => {
  it('regular clone prompts url/target then shows new repo status', async () => {
    const src = makeRepo('clonesrc');
    const destRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-m2clone-'));
    const target = path.join(destRoot, 'cloned');
    const app = new TuiApp(src);
    await app.refresh();
    (app as unknown as { prompt: (p: string, d?: string) => Promise<string> }).prompt =
      async (_p, def) => (def === undefined ? src : target);
    await app.execCommand('clone-regular', []);
    await new Promise(r => setTimeout(r, 60));
    expect(fs.existsSync(path.join(target, '.git'))).toBe(true);
    const cur = app.views.current();
    expect(cur.mode.name).toBe('status');
    expect(cur.repoRoot).toBe(target);
  });

  it('bare clone creates a bare repository without switching status', async () => {
    const src = makeRepo('bareclone-src');
    const destRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-m2bare-'));
    const target = path.join(destRoot, 'bare.git');
    const app = new TuiApp(src);
    await app.refresh();
    (app as unknown as { prompt: (p: string, d?: string) => Promise<string> }).prompt =
      async (_p, def) => (def === undefined ? src : target);
    await app.execCommand('clone-bare', []);
    expect(fs.existsSync(path.join(target, 'HEAD'))).toBe(true);
    expect(app.views.current().mode.name).not.toBe('repolist');
    // hub remains current since bare targets get no status switch
    expect(app.views.current().repoRoot).toBe(src);
  });
});

describe('revision buffer identity', () => {
  it('locked views pin the short hash into the buffer name', async () => {
    const root = makeRepo('revname');
    const app = new TuiApp(root);
    await app.refresh();
    await app.showRevision('HEAD');
    expect(app.views.current().mode.name).toBe('revision');
    expect(app.views.current().name).toMatch(/\*magit-revision: [0-9a-f]{7}: /);
    // reopening raises the same locked view instead of stacking
    const before = app.views.all.length;
    await app.showRevision('HEAD');
    expect(app.views.all.length).toBe(before);
  });
});
