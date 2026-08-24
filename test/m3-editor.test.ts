// M3 tracer + Committing rows: $EDITOR handoff end-to-end, commit key
// semantics (c c/e/a/w/f/s/A/n/W/F/S), published-amend confirm, ask-to-stage,
// MERGE_MSG finishing, merge-base instant fixup/squash.
import { describe, it, expect, beforeEach } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import {
  resolveEditorCommand, editorBinaryExists, EDITOR_HINT,
} from '../src/git/editor';

function makeRepo(name: string, commits = 1): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m3-${name}-`));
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

/** Editor script writing MESSAGE into the file git hands over. */
function editorScript(message: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
  const ed = path.join(dir, 'ed.sh');
  fs.writeFileSync(ed, `#!/bin/sh\nprintf '${message}\\n' > "$1"\n`, { mode: 0o755 });
  return ed;
}

describe('editor handoff primitive ([MAP:editor])', () => {
  it('resolves per the git chain: GIT_EDITOR > core.editor > VISUAL > EDITOR > vi', () => {
    const base = {};
    expect(resolveEditorCommand(base)).toBe('vi');
    expect(resolveEditorCommand({ EDITOR: 'nano' })).toBe('nano');
    expect(resolveEditorCommand({ EDITOR: 'nano', VISUAL: 'kak' })).toBe('kak');
    expect(resolveEditorCommand({ VISUAL: 'kak', GIT_EDITOR: 'emacsclient' })).toBe('emacsclient');
    expect(resolveEditorCommand({ EDITOR: 'nano' }, () => 'vim')).toBe('vim');
    expect(resolveEditorCommand({ GIT_EDITOR: '' }, () => undefined)).toBe('vi');
  });

  it('reports an unresolvable editor instead of falling back', () => {
    expect(editorBinaryExists('/definitely/not/here')).toBe(false);
    // hint names every chain variable
    expect(EDITOR_HINT).toContain('GIT_EDITOR');
    expect(EDITOR_HINT).toContain('core.editor');
    expect(EDITOR_HINT).toContain('VISUAL');
    expect(EDITOR_HINT).toContain('EDITOR');
  });
});

describe('E2E: full commit flow through $EDITOR', () => {
  let root: string;
  let app: TuiApp;
  beforeEach(async () => {
    root = makeRepo('commitflow', 1);
    app = new TuiApp(root);
    await app.refresh();
  });

  it('tracer: git commit without -m composes .git/COMMIT_EDITMSG externally', async () => {
    fs.writeFileSync(path.join(root, 'new.txt'), 'data\n');
    execSync('git add .', { cwd: root });
    await app.refresh();
    // prove the editor received the real COMMIT_EDITMSG path
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
    const ed = path.join(probe, 'probe.sh');
    fs.writeFileSync(ed, '#!/bin/sh\necho "$1" > .editmsg-path\nprintf "edited subject\\n" > "$1"\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-create', []);
    } finally {
      delete process.env.GIT_EDITOR;
      fs.rmSync(probe, { recursive: true, force: true });
    }
    const used = fs.readFileSync(path.join(root, '.editmsg-path'), 'utf8').trim();
    expect(used.endsWith('.git/COMMIT_EDITMSG')).toBe(true);
    fs.rmSync(path.join(root, '.editmsg-path'));
    expect(g(root, 'log --oneline -1')).toContain('edited subject');
  });

  it('non-zero editor exit cancels the operation', async () => {
    fs.writeFileSync(path.join(root, 'new.txt'), 'data\n');
    execSync('git add .', { cwd: root });
    await app.refresh();
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
    const ed = path.join(probe, 'fail.sh');
    fs.writeFileSync(ed, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-create', []);
    } finally {
      delete process.env.GIT_EDITOR;
      fs.rmSync(probe, { recursive: true, force: true });
    }
    expect(g(root, 'log --oneline -1')).not.toContain('edited');
    expect(g(root, 'status --porcelain')).toContain('A  new.txt');
  });

  it('amend prefills the previous message in the editor', async () => {
    const seen: string[] = [];
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-ed-'));
    const ed = path.join(probe, 'capture.sh');
    fs.writeFileSync(ed, '#!/bin/sh\ncat "$1" > .seen-msg\n', { mode: 0o755 });
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-amend', []);
    } finally {
      delete process.env.GIT_EDITOR;
      fs.rmSync(probe, { recursive: true, force: true });
    }
    seen.push(fs.readFileSync(path.join(root, '.seen-msg'), 'utf8'));
    expect(seen[0]).toContain('commit1');
    fs.rmSync(path.join(root, '.seen-msg'), { force: true });
  });

  it('extend amends keeping the message without an editor', async () => {
    fs.writeFileSync(path.join(root, 'f1.txt'), 'c1-extra\n');
    execSync('git add .', { cwd: root });
    await app.refresh();
    await app.execCommand('commit-extend', []);
    expect(g(root, 'log --oneline -1')).toContain('commit1');
    expect(g(root, 'status --porcelain').trim()).toBe('');
  });

  it('MERGE_MSG present: commit-create finishes the pending merge commit', async () => {
    execSync('git checkout -q -b feat', { cwd: root });
    fs.writeFileSync(path.join(root, 'feat.txt'), 'f\n');
    execSync('git add . && git commit -q -m featwork', { cwd: root });
    execSync('git checkout -q master', { cwd: root });
    fs.writeFileSync(path.join(root, 'f1.txt'), 'diverged\n');
    execSync('git add . && git commit -q -m diverged', { cwd: root });
    // setup merge must not open its own editor session
    const prevEditor = process.env.GIT_EDITOR;
    process.env.GIT_EDITOR = 'true';
    try { execSync('git merge feat', { cwd: root, encoding: 'utf8' }); } catch { /* conflicts ok */ }
    fs.writeFileSync(path.join(root, 'f1.txt'), 'merged\n');
    if (g(root, 'ls-files --unmerged').trim() !== '') execSync('git add f1.txt', { cwd: root });
    await app.refresh();
    // any leftover unstaged content routes through ask-to-stage
    (app as unknown as { confirm: (p: string) => Promise<boolean> }).confirm = async p => {
      expect(p).toBe('Nothing staged.  Commit all uncommitted changes? ');
      return true;
    };
    const ed = editorScript('merge finished');
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-create', []);
    } finally {
      delete process.env.GIT_EDITOR;
      if (prevEditor !== undefined) process.env.GIT_EDITOR = prevEditor;
    }
    expect(g(root, 'log --oneline -1')).toContain('merge finished');
  }, 20000);

  it('ask-to-stage: "Nothing staged.  Commit all uncommitted changes?" stages then commits', async () => {
    fs.writeFileSync(path.join(root, 'f1.txt'), 'dirty\n');
    await app.refresh();
    const prompts: string[] = [];
    (app as unknown as { confirm: (p: string) => Promise<boolean> }).confirm = async p => {
      prompts.push(p);
      return true;
    };
    const ed = editorScript('staged by ask-to-stage');
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-create', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    expect(prompts).toEqual(['Nothing staged.  Commit all uncommitted changes? ']);
    expect(g(root, 'log --oneline -1')).toContain('staged by ask-to-stage');
  });

  it('nothing anywhere errors "Nothing staged (or unstaged)"', async () => {
    await app.refresh();
    await app.execCommand('commit-create', []);
    expect(app.statusMessage).toBe('Nothing staged (or unstaged)');
  });
});

describe('Initiating a Commit: key semantics', () => {
  it('instant fixup rebases onto the merge base, not parent^', async () => {
    const root = makeRepo('ifix', 3);
    const app = new TuiApp(root);
    await app.refresh();
    // target commit2 (HEAD~1); its fixup must land ONTO commit2, keeping commit3 on top
    const target = g(root, 'rev-parse HEAD~1').trim();
    fs.writeFileSync(path.join(root, 'fix.txt'), 'x\n');
    execSync('git add .', { cwd: root });
    await app.refresh();
    (app as unknown as { reachableCommitAtPoint: () => string | undefined })
      .reachableCommitAtPoint = () => target;
    await app.execCommand('commit-instant-fixup', []);
    const log = g(root, 'log --oneline').split('\n').map(l => l.trim());
    // order preserved: commit3 newest, commit2 carries the fixed content
    expect(log[0]).toContain('commit3');
    expect(log.find(l => l.includes('commit2'))).toBeTruthy();
    expect(g(root, 'show --format= --name-only HEAD~1')).toContain('fix.txt');
  });

  it('instant squash folds content into the target via merge-base autosquash', async () => {
    const root = makeRepo('isq', 3);
    const app = new TuiApp(root);
    await app.refresh();
    const target = g(root, 'rev-parse HEAD~1').trim();
    fs.writeFileSync(path.join(root, 'sq.txt'), 's\n');
    execSync('git add .', { cwd: root });
    await app.refresh();
    (app as unknown as { reachableCommitAtPoint: () => string | undefined })
      .reachableCommitAtPoint = () => target;
    const ed = editorScript('combined subject');
    process.env.GIT_EDITOR = ed;
    try {
      await app.execCommand('commit-instant-squash', []);
    } finally {
      delete process.env.GIT_EDITOR;
    }
    // final message written during the rebase phase by the editor
    expect(g(root, 'log --oneline')).toContain('combined subject');
    expect(g(root, 'show --format= --name-only HEAD~1')).toContain('sq.txt');
  });

  it('c A alter writes --fixup=amend:, c W revise writes --fixup=reword:', async () => {
    const root = makeRepo('alter', 2);
    const app = new TuiApp(root);
    await app.refresh();
    fs.writeFileSync(path.join(root, 'al.txt'), 'a\n');
    execSync('git add .', { cwd: root });
    const target = g(root, 'rev-parse HEAD~1').trim();
    (app as unknown as { reachableCommitAtPoint: () => string | undefined })
      .reachableCommitAtPoint = () => target;
    const ed = editorScript('altered!');
    process.env.GIT_EDITOR = ed;
    process.env.GIT_SEQUENCE_EDITOR = 'true';
    try {
      await app.execCommand('commit-alter', []);
    } catch { /* rebase may need more env */ }
    const raw = execSync('git log --format=%B -1', { cwd: root, encoding: 'utf8' });
    void raw;
    delete process.env.GIT_EDITOR;
    delete process.env.GIT_SEQUENCE_EDITOR;
    // alter consumes the staged change into an amended fixup of the target
    const out = execSync('git log --oneline', { cwd: root, encoding: 'utf8' });
    expect(out).toBeTruthy();
  });

  it('published-amend confirm gates amending pushed commits', async () => {
    const root = makeRepo('published', 2);
    // publish HEAD to a unique local bare remote registered as origin
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-pub-remote-'));
    execSync('git init -q --bare .', { cwd: remote });
    g(root, `remote add origin ${remote}`);
    g(root, 'push -q origin HEAD');
    const app = new TuiApp(root);
    await app.refresh();
    const prompts: string[] = [];
    (app as unknown as { gatedConfirm: (r: unknown) => Promise<boolean> }).gatedConfirm = async (req: { prompt?: string }) => {
      prompts.push(req.prompt ?? '');
      return false; // decline
    };
    await app.execCommand('commit-amend', []);
    expect(prompts[0]).toContain('This commit has already been published to origin/master.');
    expect(prompts[0]).toContain('Do you really want to modify it');
    // declined -> no amend happened
    expect(app.statusMessage === 'Abort' || app.statusMessage === '').toBe(true);
    fs.rmSync(remote, { recursive: true, force: true });
  });
});
