import { describe, it, expect, beforeAll } from 'vitest';
import { makeTestRepo, TestRepo } from './helpers/repo';
import { internalMagitStatus } from '../src/git/status';
import { buildStatusSections } from '../src/buffers/statusView';
import { flatten } from '../src/ui/section';

describe('status buffer view', () => {
  let repo: TestRepo;
  let lines: string[];

  beforeAll(async () => {
    repo = makeTestRepo('view');
    repo.write('a.txt', 'one\n');
    repo.git(['add', '.']);
    repo.git(['commit', '-q', '-m', 'initial']);
    repo.append('a.txt', 'two\n');
    repo.write('new.ts', 'x\n');
    const st = await internalMagitStatus(repo.root);
    const root = buildStatusSections(st)[0]!;
    lines = flatten(root).map(r => r.text);
  });

  it('renders header with HEAD name', () => {
    expect(lines.some(l => l.startsWith('Head:'))).toBe(true);
  });

  it('lists untracked files', () => {
    expect(lines.join('\n')).toContain('Untracked files:');
    expect(lines.join('\n')).toContain('new.ts');
  });

  it('lists unstaged sections; empty staged section is omitted (magit behavior)', () => {
    expect(lines.join('\n')).not.toContain('Staged changes:');
    expect(lines.join('\n')).toContain('Unstaged changes:');
    expect(lines.join('\n')).toContain('modified      a.txt');
  });

  it('staging a file makes the staged section appear with hook name', async () => {
    repo.git(['add', 'a.txt']);
    const st = await internalMagitStatus(repo.root);
    const root = buildStatusSections(st)[0]!;
    const staged = root.children.find(s => s.type === 'staged');
    expect(staged).toBeDefined();
    expect(staged!.header).toBe('Staged changes:');
    expect(staged!.hookName).toBe('magit-insert-staged-changes');
    repo.git(['reset', '-q']);
  });

  it('shows recent commits', () => {
    expect(lines.join('\n')).toContain('Recent commits:');
    expect(lines.join('\n')).toContain('initial');
  });

  it('file rows carry change values for staging', async () => {
    const st = await internalMagitStatus(repo.root);
    const root = buildStatusSections(st)[0]!;
    const rows = flatten(root);
    const fileRow = rows.find(r => r.text.includes('a.txt') && r.section.type === 'unstaged' || r.section.type === 'file' && (r.section.value as any)?.change?.file === 'a.txt');
    void fileRow;
    // find the file section row
    const row = rows.find(r => (r.section.value as any)?.change?.file === 'a.txt');
    expect(row).toBeDefined();
    expect((row!.section.value as any).kind).toBe('unstaged');
  });
});
