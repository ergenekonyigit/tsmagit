import { describe, it, expect } from 'vitest';
import { parseKeySequence, keyId } from '../src/util/keys';

describe('parseKeySequence', () => {
  it('maps plain printable chars', () => {
    expect(parseKeySequence('a')).toEqual([{ type: 'char', char: 'a', raw: 'a' }]);
    expect(parseKeySequence('!')).toEqual([{ type: 'char', char: '!', raw: '!' }]);
  });

  it('maps control chars', () => {
    // 0x01 => C-a
    expect(parseKeySequence('\x01')).toEqual([{ type: 'ctrl', key: 'a', raw: '\x01' }]);
    expect(parseKeySequence('\x03')).toEqual([{ type: 'ctrl', key: 'c', raw: '\x03' }]);
    expect(parseKeySequence('\r')).toEqual([{ type: 'key', key: 'RET', raw: '\r' }]);
    expect(parseKeySequence('\t')).toEqual([{ type: 'key', key: 'TAB', raw: '\t' }]);
    expect(parseKeySequence('\x1b')).toEqual([{ type: 'key', key: 'ESC', raw: '\x1b' }]);
    expect(parseKeySequence('\x7f')).toEqual([{ type: 'key', key: 'DEL', raw: '\x7f' }]);
  });

  it('parses CSI arrow keys', () => {
    const seq = parseKeySequence('\x1b[A');
    expect(seq.length).toBe(1);
    expect(seq[0]).toMatchObject({ type: 'key', key: '<up>' });
  });

  it('parses CSI page up/down, home/end, delete', () => {
    expect(parseKeySequence('\x1b[5~')[0]).toMatchObject({ type: 'key', key: '<prior>' });
    expect(parseKeySequence('\x1b[6~')[0]).toMatchObject({ type: 'key', key: '<next>' });
    expect(parseKeySequence('\x1b[H')[0]).toMatchObject({ type: 'key', key: '<home>' });
    expect(parseKeySequence('\x1b[F')[0]).toMatchObject({ type: 'key', key: '<end>' });
    expect(parseKeySequence('\x1b[3~')[0]).toMatchObject({ type: 'key', key: '<delete>' });
  });

  it('parses alt-modified keys', () => {
    expect(parseKeySequence('\x1bx')).toEqual([{ type: 'alt', key: 'x', raw: '\x1bx' }]);
  });

  it('keeps incomplete escape alone as ESC', () => {
    expect(parseKeySequence('\x1b')).toEqual([{ type: 'key', key: 'ESC', raw: '\x1b' }]);
  });

  it('splits multi-key paste into sequence of events', () => {
    const seq = parseKeySequence('abc');
    expect(seq.map(k => (k as any).char)).toEqual(['a', 'b', 'c']);
  });
});

describe('keyId normalization', () => {
  it('produces stable ids for binding lookup', async () => {
    const { keyId } = await import('../src/util/keys');
    expect(keyId({ type: 'char', char: 'g', raw: 'g' })).toBe('g');
    expect(keyId({ type: 'ctrl', key: 'x', raw: '' })).toBe('C-x');
    expect(keyId({ type: 'key', key: 'RET', raw: '' })).toBe('RET');
    expect(keyId({ type: 'alt', key: 'x', raw: '' })).toBe('M-x');
  });
});

describe('terminal mapping keys', () => {
  it('parses C-SPC (NUL) for set-mark', () => {
    expect(parseKeySequence('\x00').map(keyId)).toEqual(['C-SPC']);
  });

  it('parses backtab CSI Z as S-TAB', () => {
    expect(parseKeySequence('\x1b[Z').map(keyId)).toEqual(['S-TAB']);
  });

  it('parses ESC TAB as M-TAB', () => {
    expect(parseKeySequence('\x1b\t').map(keyId)).toEqual(['M-TAB']);
  });

  it('parses M-1 style alt digits for level commands', () => {
    expect(parseKeySequence('\x1b4').map(keyId)).toEqual(['M-4']);
  });
});
