import { describe, it, expect } from 'vitest';
import { Section, flatten, enclosingSectionOfType } from '../src/ui/section';

function sampleRoot(): Section {
  const root = new Section('root');
  const stashes = new Section('stashes', 'Stashes:');
  stashes.addLine('stash@{0}', { value: { index: 0 } });
  const unstaged = new Section('unstaged', 'Unstaged changes:');
  const file = new Section('file', 'modified   foo.ts', { file: 'foo.ts' });
  const hunk = new Section('hunk', '@@ -1,2 +1,3 @@', { file: 'foo.ts' });
  hunk.addLine('+added line', { style: 'add' });
  hunk.addLine('-removed line', { style: 'del' });
  file.addSection(hunk);
  unstaged.addSection(file);
  root.addSection(stashes);
  root.addSection(unstaged);
  return root;
}

describe('Section tree', () => {
  it('flattens into visible rows with paths', () => {
    const rows = flatten(sampleRoot());
    expect(rows.map(r => r.text)).toEqual([
      'Stashes:', 'stash@{0}', 'Unstaged changes:', 'modified   foo.ts', '@@ -1,2 +1,3 @@', '+added line', '-removed line',
    ]);
    const hunkRow = rows[4]!;
    expect(hunkRow.section.type).toBe('hunk');
    expect(enclosingSectionOfType(hunkRow, ['file'])?.value).toEqual({ file: 'foo.ts' });
  });

  it('hidden sections collapse to their header row only', () => {
    const root = sampleRoot();
    // hide the hunk
    const rows0 = flatten(root);
    rows0[4]!.section.hidden = true;
    const rows = flatten(root);
    expect(rows.map(r => r.text)).toEqual([
      'Stashes:', 'stash@{0}', 'Unstaged changes:', 'modified   foo.ts', '@@ -1,2 +1,3 @@',
    ]);
  });

  it('depth computes nesting level', () => {
    const rows = flatten(sampleRoot());
    expect(rows[0]!.path.length).toBe(2); // root>stashes
    expect(rows[4]!.path.length).toBe(4); // root>unstaged>file>hunk
  });

  it('enclosingSectionOfType finds nearest matching ancestor inclusive', () => {
    const rows = flatten(sampleRoot());
    const hunkRow = rows[4]!;
    expect(enclosingSectionOfType(hunkRow, ['hunk'])?.type).toBe('hunk');
    expect(enclosingSectionOfType(hunkRow, ['unstaged'])?.type).toBe('unstaged');
    expect(enclosingSectionOfType(hunkRow, ['nonexistent'])).toBeUndefined();
  });
});
