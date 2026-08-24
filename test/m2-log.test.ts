// M2 · Inspecting — Logging family: sectioned log buffers, margin, limits,
// reflog classification, cherries, selection logs (Select from Log).
import { describe, it, expect, beforeAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { flatten } from '../src/ui/section';
import { GitContext as GitContextCtor } from '../src/commands/context';
import {
  parseLogEntries, classifyReflog, parseReflog, parseCherry,
  ageOf, defaultMargin, fetchCherries,
} from '../src/buffers/logView';

function makeRepo(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m2log-${name}-`));
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Tester');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  g('add .');
  g('commit -q -m initial');
  return root;
}
function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

describe('log entry parsing / classification units', () => {
  it('parses structured log output into entries with refs', () => {
    const out = `<h1>\x1fa1b2c3d\x1fAlice\x1f2026-01-01T00:00:00Z\x1fsubject one\x1fHEAD -> main, tag: v1\x1e\n<h2>\x1fb4c5d6e\x1fBob\x1f2026-01-02T00:00:00Z\x1fsubject two\x1f`;
    const entries = parseLogEntries(out);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ shortHash: 'a1b2c3d', message: 'subject one' });
    expect(entries[0]!.refs).toEqual(['HEAD -> main', 'tag: v1']);
    expect(entries[1]!.refs).toEqual([]);
  });

  it('classifies reflog messages into actions', () => {
    expect(classifyReflog('commit: add thing')).toBe('commit');
    expect(classifyReflog('checkout: moving from main to dev')).toBe('checkout');
    expect(classifyReflog('reset: moving to HEAD~1')).toBe('reset');
    expect(classifyReflog('rebase (start): checkout')).toBe('rebase');
    expect(classifyReflog('pull: fast-forward')).toBe('pull');
    expect(classifyReflog('whatever')).toBe('other');
  });

  it('parses raw reflog format output', () => {
    const out = 'HEAD@{0}\x1fabc1234567890\x1fcommit: x\nHEAD@{1}\x1fdef1234567890\x1freset: y';
    const entries = parseReflog(out);
    expect(entries[0]).toMatchObject({ selector: 'HEAD@{0}', action: 'commit' });
    expect(entries[1]!.action).toBe('reset');
  });

  it('parses git cherry output into +/- markers', () => {
    const parsed = parseCherry('+ abc1234 feat work\n- def5678 already there');
    expect(parsed[0]).toMatchObject({ marker: '+', subject: 'feat work' });
    expect(parsed[1]!.marker).toBe('-');
  });

  it('humanizes ages', () => {
    const now = new Date('2026-08-24T12:00:00Z');
    expect(ageOf('2026-08-24T11:30:00Z', now).text).toBe('30 minutes ago');
    expect(ageOf('2026-08-17T12:00:00Z', now).abbrev).toBe('1w');
    expect(defaultMargin(true).shown).toBe(true);
  });
});

describe('sectioned log buffers', () => {
  let root: string;
  let app: TuiApp;

  beforeAll(async () => {
    root = makeRepo('sections');
    for (const msg of ['second', 'third']) {
      fs.appendFileSync(path.join(root, 'a.txt'), `${msg}\n`);
      g(root, `add .`);
      g(root, `commit -q -m ${msg}`);
    }
    app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('log-current', []);
  });

  it('renders one commit section per entry with author/date body', () => {
    expect(app.buffer.mode.name).toBe('log');
    const commits = app.buffer.root.children[0]!.children.filter(s => s.type === 'commit');
    expect(commits.length).toBeGreaterThanOrEqual(3);
    expect(commits[0]!.header).toMatch(/^[0-9a-f]{7} .*third$/);
    expect(commits[0]!.lines.map(l => l.text).some(t => t.startsWith('Author:'))).toBe(true);
  });

  it('margin toggle decorates headings ([age author])', () => {
    const b = app.buffer;
    b.meta.margin = { ...defaultMargin(), shown: true };
    return app.rebuildView(b).then(() => {
      const heads = b.rows.filter(r => r.section.type === 'commit').map(r => r.text);
      expect(heads.some(t => t.startsWith('['))).toBe(true);
    });
  });

  it('--graph extra arg splices graph prefixes before hashes', async () => {
    await app.execCommand('log-head', []);
    app.buffer.meta.margin = { ...defaultMargin(), shown: false };
    app.buffer.meta.extraArgs = ['--graph'];
    await app.rebuildView(app.buffer);
    const firstCommitRow = app.buffer.rows.find(r => r.section.type === 'commit');
    expect(firstCommitRow!.text.startsWith('* ')).toBe(true);
  });

  it('=,+,- adjust the commit limit', async () => {
    const b = app.buffer;
    b.meta.limit = 2;
    app.handleKey('-');
    await new Promise(r => setTimeout(r, 40));
    expect(b.meta.limit).toBe(1);
    app.handleKey('+');
    await new Promise(r => setTimeout(r, 40));
    expect(b.meta.limit).toBe(2);
  });

  it('SPC opens the revision view for the commit at point ([MAP:views])', async () => {
    const idx = app.buffer.rows.findIndex(r => r.section.type === 'commit');
    app.buffer.cursor = idx;
    app.handleKey(' ');
    await new Promise(r => setTimeout(r, 20));
    expect(app.views.current().mode.name).toBe('revision');
  });
});

describe('reflog buffer', () => {
  it('shows classified entry sections after history rewrites', async () => {
    const root = makeRepo('reflog');
    g(root, 'reset -q --hard HEAD~0');
    execSync('git reset -q --hard HEAD', { cwd: root }); // no-op
    fs.writeFileSync(path.join(root, 'a.txt'), 'two\n');
    g(root, 'add .');
    g(root, 'commit -q -m second');
    execSync('git reset -q --hard HEAD~1', { cwd: root });
    const app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('reflog', []);
    expect(app.buffer.mode.name).toBe('reflog');
    const entryRows = flatten(app.buffer.root).filter(r => r.section.type === 'reflog-entry');
    expect(entryRows.length).toBeGreaterThanOrEqual(3);
    const hooks = flatten(app.buffer.root).map(r => r.section.hookName);
    expect(hooks).toContain('magit-reflog-reset');
    expect(hooks).toContain('magit-reflog-commit');
  });
});

describe('cherries', () => {
  it('fetches + unmatched commits between diverged branches', async () => {
    const root = makeRepo('cherry');
    g(root, 'checkout -q -b feature');
    fs.writeFileSync(path.join(root, 'feat.txt'), 'x\n');
    g(root, 'add .');
    g(root, 'commit -q -m feature-only-work');
    const app = new TuiApp(root);
    await app.refresh();
    const data = fetchCherries((app as unknown as { ctx: ReturnType<typeof GitContextCtor> }).ctx, 'master', 'feature');
    expect(data.plus.some(c => c.subject === 'feature-only-work' && c.marker === '+')).toBe(true);
    expect(data.minus).toHaveLength(0);
  });

  it('Y opens the cherry buffer against the upstream when configured', async () => {
    const root = makeRepo('cherrybuf');
    g(root, 'checkout -q -b feature');
    fs.writeFileSync(path.join(root, 'feat.txt'), 'y\n');
    g(root, 'add .');
    g(root, 'commit -q -m feature-cherry-buf');
    execSync('git branch --set-upstream-to=master feature', { cwd: root });
    const app = new TuiApp(root);
    await app.refresh();
    await app.handleKey('Y');
    expect(app.buffer.mode.name).toBe('cherry');
    const text = app.buffer.renderText();
    expect(text).toContain('Commits in feature not merged into');
  });
});

describe('Select from Log', () => {
  it('C-c C-c picks the commit at point and feeds the consumer', async () => {
    const root = makeRepo('select');
    for (const m of ['one', 'two']) {
      fs.appendFileSync(path.join(root, 'a.txt'), `${m}\n`);
      g(root, 'add .');
      g(root, `commit -q -m ${m}`);
    }
    const app = new TuiApp(root);
    await app.refresh();
    const pending = app.pickCommitViaLog('Fixup into commit');
    expect(app.views.current().mode.name).toBe('log-select');
    const buf = app.views.current();
    const commitRows = buf.rows.filter(r => r.sectionStart && r.section.type === 'commit');
    expect(commitRows.length).toBe(3);
    buf.cursor = buf.rows.indexOf(commitRows[0]!); // "two" (newest first)
    app.handleKey('C-c');
    app.handleKey('C-c');
    const picked = await pending;
    const expected = execSync('git rev-parse HEAD', { cwd: root }).toString().trim();
    expect(picked).toBe(expected);
  });

  it('C-c C-k aborts and resolves undefined', async () => {
    const root = makeRepo('selectabort');
    const app = new TuiApp(root);
    await app.refresh();
    const pending = app.pickCommitViaLog('Pick');
    app.handleKey('C-c');
    app.handleKey('C-k');
    expect(await pending).toBeUndefined();
  });

  it('squash flow consumes a selection log instead of completion', async () => {
    const root = makeRepo('squashflow');
    fs.writeFileSync(path.join(root, 'a.txt'), 'base\n');
    g(root, 'add .');
    g(root, 'commit -q -m base');
    fs.writeFileSync(path.join(root, 'b.txt'), 'feature work\n');
    g(root, 'add .');
    g(root, 'commit -q -m feature-commit');
    // staged tweak that would be folded into the picked commit
    fs.appendFileSync(path.join(root, 'a.txt'), 'tweak\n');
    g(root, 'add .');

    const app = new TuiApp(root);
    await app.refresh();
    const done = app.execCommand('commit-instant-fixup', []);
    await new Promise(r => setTimeout(r, 30)); // selection log opened instead of a prompt
    const buf = app.views.current();
    expect(buf.mode.name).toBe('log-select');
    const rows = buf.rows.filter(r => r.sectionStart && r.section.type === 'commit');
    expect(rows.length).toBe(3); // initial + base + feature-commit
    // aborting the selection cancels the whole command
    app.handleKey('C-c');
    app.handleKey('C-k');
    await done;
    const log = execSync('git log --oneline', { cwd: root }).toString().trim();
    expect(log.split('\n')).toHaveLength(3);
    // the tweak remains staged, untouched
    expect(g(root, 'diff --cached --name-only').trim()).toBe('a.txt');
  });
});
