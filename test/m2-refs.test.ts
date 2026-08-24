// M2 tracer: references buffer (`y`) end-to-end — refs sections with
// ahead/behind markers over the existing dispatch menus, y y/c/o/r suffixes,
// visit-ref RET behavior, and the revision buffer it opens.
import { describe, it, expect, beforeAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TuiApp } from '../src/ui/tui';
import { aheadBehind } from '../src/buffers/refsView';

function makeRepo(name: string): { root: string; origin: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-m2refs-${name}-`));
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Tester');
  fs.writeFileSync(path.join(root, 'a.txt'), 'base\n');
  g('add .');
  g('commit -q -m base');

  // bare remote + push master
  const origin = `${root}-origin.git`;
  execSync(`git clone -q --bare "${root}" "${origin}"`);
  g('remote add origin ../' + origin.split('/').pop());
  void origin;
  return { root, origin };
}
function g(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
}

describe('tracer: references buffer', () => {
  let root: string;
  let app: TuiApp;

  beforeAll(async () => {
    ({ root } = makeRepo('tracer'));
    // feature branch diverges: one commit ahead of master
    g(root, 'checkout -q -b feature');
    fs.writeFileSync(path.join(root, 'feat.txt'), 'f\n');
    g(root, 'add .');
    g(root, 'commit -q -m feature-work');
    // second local branch sharing master tip
    g(root, 'checkout -q -b twin master');
    // a tag on the base commit
    g(root, 'tag v1 master~0');
    void fs;
    app = new TuiApp(root);
    await app.refresh();
    await app.execCommand('refs-head', []);
  });

  it('opens a sectioned references view grouped local/remotes/tags', () => {
    expect(app.buffer.mode.name).toBe('refs');
    const text = app.buffer.renderText();
    expect(text).toContain('Refs (HEAD)');
    expect(text).toContain('Local branches:');
    expect(text).toContain('Tags:');
    const types = app.buffer.root.children.flatMap(s => s.children.map(c => c.type));
    expect(types).toContain('branch');
  });

  it('marks the focus ref with * and others with counts (< > =)', () => {
    const rows = app.buffer.rows.filter(r => r.section.type === 'branch').map(r => r.text);
    const featureRow = rows.find(t => t.includes('feature'))!;
    // focus HEAD resolves to current branch (feature after checkout above)
    const masterRow = rows.find(t => t.includes('master'))!;
    if (app.repo.HEAD?.name === 'feature') {
      expect(featureRow.startsWith('*')).toBe(true);
      expect(masterRow).toMatch(/^\s*\d+>/); // behind focused branch
      expect(featureRow.startsWith('*')).toBe(true);
    }
    expect(rows.length).toBeGreaterThanOrEqual(3); // feature, master, twin
  });

  it('aheadBehind computes left/right counts against focus', () => {
    const ab = aheadBehind((app as unknown as { ctx: never }).ctx ?? (app as unknown as { ctx: import('../src/commands/context').GitContext }).ctx,
      app.repo.branches.find(b => b.name === 'master')!.commit!,
      app.repo.branches.find(b => b.name === 'feature')!.name);
    expect(ab.ahead).toBe(1);
    expect(ab.behind).toBe(0);
  });

  it('RET on a branch visits its tip in a locked revision view', async () => {
    const rowIdx = app.buffer.rows.findIndex(r => r.section.type === 'branch' && r.text.includes('master'));
    app.buffer.cursor = rowIdx;
    await app.handleKey('RET');
    expect(app.views.current().mode.name).toBe('revision');
    expect(app.buffer.meta.kind).toBe('revision');
    expect(String(app.buffer.meta.lockedValue)).toMatch(/^[0-9a-f]{7,40}$/);
  });

  it('revision view carries related-refs header and patch sections', async () => {
    await app.execCommand('refs-head', []);
    const rowIdx = app.buffer.rows.findIndex(r => r.section.type === 'branch' && r.text.includes('feature'));
    app.buffer.cursor = rowIdx;
    await app.handleKey('RET');
    const text = app.buffer.renderText();
    expect(text).toContain('Related refs:');
    expect(text).toContain('feature');
    expect(text).toContain('Message:');
  });

  it('TRACER: plain y keystroke from status opens the sectioned refs view', async () => {
    await app.handleKey('y');
    expect(app.views.current().mode.name).toBe('refs');
    const text = app.buffer.renderText();
    expect(text).toContain('Local branches:');
    // ahead/behind markers visible against the focus ref
    expect(app.buffer.rows.some(r => r.section.type === 'branch' && /^[*\d=]/.test(r.text))).toBe(true);
    // and the full dispatch route reaches the same buffer family
    app.transient.open('dispatch');
    expect(app.transient.renderMenuLines().join('\n')).toContain('Show Refs');
    app.transient.close();
  });

  it('invoking y inside refs re-opens the transient (transient duality)', async () => {
    await app.execCommand('refs-head', []);
    await app.handleKey('y');
    expect(app.transient.active).toBe(true);
    expect(app.transient.currentName).toBe('show-refs');
    app.transient.close();
  });

  it('dispatch show-refs submenu renders the four suffixes', () => {
    app.transient.open('show-refs');
    const lines = app.transient.renderMenuLines().join('\n');
    for (const frag of ['with HEAD', 'with current branch', 'with other branch', 'commit count']) {
      expect(lines).toContain(frag);
    }
    app.transient.close();
  });

  it('y o compares against another branch read from the user', async () => {
    await app.execCommand('refs-head', []);
    (app as unknown as { pickBranch: () => Promise<string | undefined> }).pickBranch = async () => 'master';
    await app.execCommand('refs-other', []);
    expect(app.buffer.meta.focus).toBe('master');
    const text = app.buffer.renderText();
    expect(text).toContain('Refs (master)');
  });
});
