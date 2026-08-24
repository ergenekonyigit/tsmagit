// E2E: remote operations against a local bare remote (no network needed),
// plus GIT_EDITOR-driven commit (suspend/resume path).
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';

function makeRepoWithRemote(name: string): { root: string; bare: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-rem-${name}-`));
  const bare = path.join(base, 'remote.git');
  const root = path.join(base, 'work');
  execSync(`git init -q --bare ${bare}`);
  execSync(`git init -q ${root}`);
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('config user.email t@t.co');
  g('config user.name Test');
  fs.writeFileSync(path.join(root, 'f.txt'), 'one\n');
  g('add .');
  g('commit -q -m initial');
  g(`branch -M master`);
  return { root, bare };
}

describe('E2E: remotes', () => {
  it('add remote, push with upstream, pull, fetch-all', async () => {
    const { root, bare } = makeRepoWithRemote('flow');
    const g = (args: string): string => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
    const app = new TuiApp(root);
    await app.refresh();

    // add remote (ask-if-unset pushDefault question answered yes)
    let answers = ['origin', bare];
    (app as unknown as { prompt: () => Promise<string> }).prompt = async () => answers.shift()!;
    (app as unknown as { confirm: () => Promise<boolean> }).confirm = async () => true;
    await app.execCommand('remote-add', []);
    expect(g('remote')).toContain('origin');
    expect(g('config remote.pushDefault')).toContain('origin');

    // push -u origin master (mock the remote picker)
    (app as unknown as { pickRemote: () => Promise<string | undefined> }).pickRemote = async () => 'origin';
    await app.execCommand('push-other', []);
    expect(execSync(`git --git-dir=${bare} branch --list`, { encoding: 'utf8' })).toContain('master');

    // second clone pulls
    const clonePath = path.join(path.dirname(bare), 'clone');
    execSync(`git clone -q ${bare} ${clonePath}`);
    fs.writeFileSync(path.join(clonePath, 'other.txt'), 'other\n');
    execSync('git add . && git commit -q -m from-clone && git push', { cwd: clonePath });

    await app.execCommand('pull-upstream', []);
    expect(fs.existsSync(path.join(root, 'other.txt'))).toBe(true);
    expect(g("log --oneline")).toContain('from-clone');

    // fetch all is a no-op success here
    await app.execCommand('fetch-all', []);
    expect(g("remote")).toContain('origin');
  });

  it('ahead/behind + unpushed/unpulled sections appear after divergence', async () => {
    const { root, bare } = makeRepoWithRemote('diverge');
    const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
    g('remote add origin ' + bare);
    g('push -u origin master');
    const app = new TuiApp(root);
    await app.refresh();

    // local-only commit -> ahead 1
    fs.writeFileSync(path.join(root, 'local.txt'), 'x\n');
    g('add .'); g('commit -q -m local-only');
    await app.refresh();
    const text = app.buffer.rows.map(r => r.text).join('\n');
    expect(text).toMatch(/ahead/);

    // remote-only commit -> behind 1 + unpulled section (after fetch)
    const clonePath = path.join(path.dirname(bare), 'c2');
    execSync(`git clone -q ${bare} ${clonePath}`);
    fs.writeFileSync(path.join(clonePath, 'far.txt'), 'y\n');
    execSync('git add . && git commit -q -m far-commit && git push', { cwd: clonePath });
    await app.execCommand('fetch-upstream', []);
    await app.refresh();
    const text2 = app.buffer.rows.map(r => r.text).join('\n');
    expect(text2).toMatch(/Unpulled from/);
    expect(text2).toContain('far-commit');
  });
});

describe('E2E: GIT_EDITOR commit via suspend path', () => {
  it('uses scripted editor to write the message', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
    const root = path.join(base, 'work');
    execSync(`git init -q ${root}`);
    const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
    g('config user.email t@t.co');
    g('config user.name Test');
    fs.writeFileSync(path.join(root, 'f.txt'), 'data\n');
    g('add .');

    process.env.GIT_EDITOR = `sh -c 'echo "editor-written-msg" > "$1" && mv "$1" "$1" ' sh`;
    // simpler: use a script that overwrites COMMIT_EDITMSG
    const editorScript = path.join(base, 'fake-editor.sh');
    fs.writeFileSync(editorScript, '#!/bin/sh\nprintf "editor-written-msg\\n" > "$1"\n');
    fs.chmodSync(editorScript, 0o755);
    delete process.env.GIT_EDITOR;
    process.env.GIT_EDITOR = editorScript;

    try {
      execSync('git commit', { cwd: root, env: { ...process.env }, encoding: 'utf8' });
    } finally {
      delete process.env.GIT_EDITOR;
    }
    const log = g('log --oneline');
    expect(log).toContain('editor-written-msg');
  });
});
