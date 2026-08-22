import { describe, it, expect } from 'vitest';
import { Screen, styleFor } from '../src/ui/screen';

describe('Screen', () => {
  it('writes text and reads back cells with styles', () => {
    const s = new Screen(10, 3);
    s.writeLine(0, 0, 'hello', { fg: 'red' });
    expect(s.cellText(0, 0, 5)).toBe('hello');
    const st = s.styleAt(0, 1);
    expect(st.fg).toBe('red');
  });

  it('clips writes beyond width and height', () => {
    const s = new Screen(5, 2);
    s.writeLine(1, 0, 'abcdefghij');
    expect(s.cellText(1, 0, 20)).toBe('abcde');
    s.writeLine(5, 0, 'x'); // row 5 out of bounds
  });

  it('wide chars occupy two cells and are not split', () => {
    const s = new Screen(6, 1);
    s.writeLine(0, 0, 'a漢b');
    // a=col0, 漢=cols1-2, b=col3
    expect(s.cellText(0, 0, 4)).toBe('a漢b');
  });

  it('resize preserves content in overlap region', () => {
    const s = new Screen(10, 2);
    s.writeLine(0, 0, 'abcdef');
    s.resize(8, 3);
    expect(s.cellText(0, 0, 6)).toBe('abcdef');
  });

  it('diffs produce minimal updates after first paint', () => {
    const s = new Screen(10, 3);
    const draw = (l1: string, l2: string) => { s.clear(); s.writeLine(0, 0, l1); s.writeLine(1, 0, l2); };
    draw('aaa', 'bbb');
    const frame1 = s.flush();
    expect(frame1).toContain('aaa');
    expect(frame1).toContain('\x1b[2J');
    draw('aaa', 'bzZ');
    const frame2 = s.flush();
    // unchanged row 0 must NOT be repainted; only changed cells 'z' and 'Z' appear
    expect(frame2).not.toContain('aaa');
    expect(frame2).toContain('zZ');
    // identical redraw -> empty output
    draw('aaa', 'bzZ');
    const frame3 = s.flush();
    expect(frame3).toBe('');
  });
});

describe('styleFor', () => {
  it('maps faces to ansi codes', () => {
    expect(styleFor({ fg: 'green', attrs: ['bold'] })).toContain('32');
    expect(styleFor({})).toBe('');
  });
});
