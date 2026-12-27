// Section machinery tests: movement, visibility, selection/region,
// introspection and type keymaps (interface-concepts rows 8-13, 16).
import { describe, it, expect } from 'vitest';
import { Section, flatten, movePreviousSection, moveNextSection,
  movePreviousSibling, moveNextSibling, moveToParent,
  cycleSectionVisibility, cycleGlobalVisibility, showLevelAll,
  sectionLevel, describeSectionBriefly, defineSectionKeymap, lookupSectionKey } from '../src/ui/section';
import { MagitBuffer } from '../src/ui/bufferModel';
import { Screen } from '../src/ui/screen';

function sampleBuffer(): MagitBuffer {
  const b = new MagitBuffer({ name: 'status', title: 'Magit' }, '*magit*');
  const root = b.root;
  const unstaged = new Section('unstaged', 'Unstaged changes:');
  unstaged.hookName = 'magit-insert-unstaged-changes';
  const f1 = new Section('file', 'modified   foo.ts', { file: 'foo.ts' });
  const h1 = new Section('hunk', '@@ -1,2 +1,3 @@', { hunk: { diff: '', file: 'foo.ts' } });
  h1.addLine('+added');
  h1.addLine('-removed');
  const f2 = new Section('file', 'modified   bar.ts', { file: 'bar.ts' });
  f1.addSection(h1);
  unstaged.addSection(f1);
  unstaged.addSection(f2);
  const recent = new Section('recent', 'Recent commits:');
  recent.hookName = 'magit-insert-unpushed-to-upstream-or-recent';
  root.addSection(unstaged);
  root.addSection(recent);
  b.setRoot(root);
  return b;
}

function rowOf(b: MagitBuffer, text: string): number {
  return b.rows.findIndex(r => r.text.includes(text));
}

describe('section movement', () => {
  it('n moves to the next visible section beginning; p moves back', () => {
    const b = sampleBuffer();
    b.cursor = 0; // 'Unstaged changes:' start
    expect(moveNextSection(b)).toBe(true);
    expect(b.rows[b.cursor]!.text).toBe('modified   foo.ts');
    moveNextSection(b);
    expect(b.rows[b.cursor]!.text).toContain('@@');
    movePreviousSection(b);
    expect(b.rows[b.cursor]!.text).toBe('modified   foo.ts');
  });

  it('p snaps to the current section start before leaving it', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, '+added'); // inside hunk
    movePreviousSection(b);
    // nearest owning section start above point is the hunk heading? the hunk
    // header is its own start row; p first snaps there only when inside it.
    expect(b.cursor).toBeLessThan(rowOf(b, '+added'));
  });

  it('M-n/M-p move between siblings with parent fallback; ^ goes up', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'modified   foo.ts');
    moveNextSibling(b);
    expect(b.rows[b.cursor]!.text).toBe('modified   bar.ts');
    movePreviousSibling(b);
    expect(b.rows[b.cursor]!.text).toBe('modified   foo.ts');
    // no previous sibling of f1 -> falls back to parent (Unstaged changes:)
    movePreviousSibling(b);
    expect(b.rows[b.cursor]!.text).toBe('Unstaged changes:');
    b.cursor = rowOf(b, 'modified   foo.ts');
    moveToParent(b);
    expect(b.rows[b.cursor]!.text).toBe('Unstaged changes:');
  });
});

describe('section visibility', () => {
  it('cycleSectionVisibility cycles collapsed -> headings -> all -> collapsed', () => {
    const b = sampleBuffer();
    const unstaged = b.root.children[0]!;
    cycleSectionVisibility(unstaged); // expanded -> collapsed
    b.refreshRows();
    let texts = b.rows.map(r => r.text);
    expect(texts).toContain('Unstaged changes:');
    expect(texts).toContain('modified   foo.ts'); // collapse indicator rows
    expect(texts).not.toContain('@@');
    cycleSectionVisibility(unstaged); // collapsed -> headings
    b.refreshRows();
    texts = b.rows.map(r => r.text);
    expect(texts).toContain('@@ -1,2 +1,3 @@');
    expect(texts).not.toContain('+added');
    cycleSectionVisibility(unstaged); // headings -> all
    b.refreshRows();
    expect(b.rows.map(r => r.text)).toContain('+added');
    cycleSectionVisibility(unstaged); // all -> collapsed
    b.refreshRows();
    texts = b.rows.map(r => r.text);
    expect(texts).not.toContain('@@');
  });

  it('S-TAB style global cycle walks level phases', () => {
    const b = sampleBuffer();
    const level = cycleGlobalVisibility(b.root);
    expect(level).toBeGreaterThan(0);
    b.refreshRows();
    // level 1: bodies hidden; collapsed sections keep their header rows
    const texts = b.rows.map(r => r.text);
    expect(texts).toContain('Unstaged changes:');
    expect(texts).not.toContain('+added');
    showLevelAll(b.root, 4);
    b.refreshRows();
    expect(b.rows.map(r => r.text)).toContain('+added');
  });

  it('collapsed sections render an ellipsis indicator at paint time', () => {
    const b = sampleBuffer();
    const unstaged = b.root.children[0]!;
    unstaged.hidden = true;
    b.refreshRows();
    const s = new Screen(60, 10);
    b.paint(s, 0, 9);
    expect(s.renderPlain()).toContain('Unstaged changes: ...');
  });

  it('levels are counted from top-level sections', () => {
    const b = sampleBuffer();
    const fileSec = b.root.children[0]!.children[0]!;
    expect(sectionLevel(fileSec)).toBe(2);
  });

  it('preserves collapsed state and point/mark identity across reorder', () => {
    const b = sampleBuffer();
    const oldUnstaged = b.root.children[0]!;
    oldUnstaged.children[0]!.hidden = true;
    b.refreshRows();
    b.cursor = rowOf(b, 'modified   foo.ts');
    b.setMark();
    b.cursor = rowOf(b, 'modified   bar.ts');
    b.scroll = rowOf(b, 'modified   foo.ts');

    const root = new Section('root');
    const unstaged = new Section('unstaged', 'Unstaged changes:');
    const bar = new Section('file', 'modified   bar.ts', { file: 'bar.ts' });
    const foo = new Section('file', 'modified   foo.ts', { file: 'foo.ts' });
    unstaged.addSection(bar);
    unstaged.addSection(foo);
    root.addSection(new Section('recent', 'Recent commits:'));
    root.addSection(unstaged);
    b.setRoot(root);

    expect(foo.hidden).toBe(true);
    expect(b.currentRow()?.text).toBe('modified   bar.ts');
    expect(b.mark !== undefined && b.rows[b.mark]?.text).toBe('modified   foo.ts');
    expect(b.rows[b.scroll]?.text).toBe('modified   foo.ts');
  });

  it('clears a mark whose section disappeared and keeps the surviving cursor', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'modified   bar.ts');
    b.setMark();
    b.cursor = rowOf(b, 'modified   foo.ts');
    const root = new Section('root');
    const unstaged = new Section('unstaged', 'Unstaged changes:');
    unstaged.addSection(new Section('file', 'modified   foo.ts', { file: 'foo.ts' }));
    root.addSection(unstaged);
    b.setRoot(root);
    expect(b.currentRow()?.text).toBe('modified   foo.ts');
    expect(b.mark).toBeUndefined();
  });
});

describe('selection / region model', () => {
  it('region over sibling headings selects same-type sections including point', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'modified   foo.ts');
    b.setMark();
    b.cursor = rowOf(b, 'modified   bar.ts');
    const sel = b.siblingSectionsInRegion();
    expect('sections' in sel && sel.sections.map(s => s.header)).toEqual(['modified   foo.ts', 'modified   bar.ts']);
  });

  it('endpoints on non-sibling types are rejected', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'Recent commits:');
    b.setMark();
    b.cursor = rowOf(b, 'modified   bar.ts');
    const sel = b.siblingSectionsInRegion();
    expect('error' in sel && sel.error.toLowerCase()).toContain('sibling');
  });

  it('region ending inside a section body is not a valid selection', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'modified   foo.ts');
    b.setMark();
    b.cursor = rowOf(b, '+added'); // hunk body row under foo.ts
    const sel = b.siblingSectionsInRegion();
    expect('error' in sel && sel.error).toContain('headings');
  });

  it('selection must include the section at point', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'modified   foo.ts');
    b.setMark();
    b.cursor = rowOf(b, 'modified   bar.ts');
    // jump away without moving mark
    b.cursor = rowOf(b, 'Recent commits:');
    const sel = b.siblingSectionsInRegion();
    expect('error' in sel).toBe(true);
  });

  it('valid selections are visualized in paint (blue background rows)', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'modified   foo.ts');
    b.setMark();
    b.cursor = rowOf(b, 'modified   bar.ts');
    const s = new Screen(60, 12);
    b.paint(s, 0, 11);
    expect(s.styleAt(rowOf(b, 'modified   foo.ts'), 0).bg).toBe('blue');
  });

  it('exchangePointAndMark swaps cursor and mark', () => {
    const b = sampleBuffer();
    b.cursor = 2;
    b.setMark();
    b.cursor = 5;
    b.exchangePointAndMark();
    expect(b.cursor).toBe(2);
    expect(b.mark).toBe(5);
  });
});

describe('introspection & type keymaps', () => {
  it('describeSectionBriefly reports lineage and value', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'modified   foo.ts');
    const d = describeSectionBriefly(b.currentRow());
    expect(d).toContain('unstaged/file');
    expect(d).toContain('foo.ts');
  });

  it('H can name the hook behind the top-level section at point via hookName', () => {
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'modified   foo.ts');
    const row = b.currentRow()!;
    const hook = [...row.path].reverse().find(s => s.hookName)?.hookName;
    expect(hook).toBe('magit-insert-unstaged-changes');
  });

  it('type keymaps dispatch per section type', () => {
    let hit = '';
    defineSectionKeymap('recent', {
      RET: ({ section }) => { hit = `visit:${section.type}`; },
    });
    const handler = lookupSectionKey('recent', 'RET');
    const b = sampleBuffer();
    b.cursor = rowOf(b, 'Recent commits:');
    handler?.({ section: b.currentRow()!.section, row: b.currentRow()! });
    expect(hit).toBe('visit:recent');
    expect(lookupSectionKey('nonexistent', 'RET')).toBeUndefined();
  });
});

describe('section options', () => {
  it('child counts append [N] to headings when enabled (magit-section-show-child-count)', async () => {
    const { setShowChildCount } = await import('../src/ui/bufferModel');
    const b = sampleBuffer();
    setShowChildCount(true);
    const s = new Screen(60, 12);
    b.paint(s, 0, 11);
    expect(s.renderPlain()).toContain('Unstaged changes: [2]');
    expect(s.renderPlain()).toContain('modified   foo.ts [1]');
    expect(s.renderPlain()).not.toContain('modified   bar.ts ['); // no children
    setShowChildCount(false);
    const s2 = new Screen(60, 12);
    b.paint(s2, 0, 11);
    expect(s2.renderPlain()).toContain('Unstaged changes:');
    expect(s2.renderPlain()).not.toContain('[2]');
  });
});
