// Named views / view stack semantics ([MAP:views]) — interface-concepts rows
// Modes and Buffers / Switching Buffers / Naming Buffers / Quitting Windows.
import { describe, it, expect } from 'vitest';
import { ViewStack, bufferName } from '../src/ui/views';
import { MagitBuffer } from '../src/ui/bufferModel';

function view(mode: string, repoRoot = '/repo', locked = false, value?: string): MagitBuffer {
  const b = new MagitBuffer({ name: mode, title: mode }, `*${mode}*`);
  b.repoRoot = repoRoot;
  b.meta.kind = mode;
  if (locked) b.meta.locked = true;
  if (value) b.meta.value = value;
  return b;
}

describe('buffer naming scheme', () => {
  it('unlocked views carry mode+repo; locked views pin their value into the title', () => {
    const taken = new Set<string>();
    expect(bufferName({ mode: 'process' }, '/home/x/proj', taken)).toBe('*magit-process: proj*');
    const locked = bufferName({ mode: 'revision', value: 'abc1234', locked: true }, '/home/x/proj', taken);
    expect(locked).toBe('*magit-revision: abc1234: proj*');
    // uniquify across same-name collisions
    const second = bufferName({ mode: 'process' }, '/home/y/proj', new Set(['*magit-process: proj*']));
    expect(second).toBe('*magit-process: proj<2>*');
  });
});

describe('view stack', () => {
  it('status hub is the bottom of the stack and can never be closed', () => {
    const status = view('status');
    const stack = new ViewStack(status);
    const diff = view('diff');
    stack.open(diff);
    expect(stack.current()).toBe(diff);
    stack.bury();
    expect(stack.current()).toBe(status);
    stack.open(view('log'));
    stack.closeCurrent();
    expect(stack.all.length).toBe(1);
  });

  it('one unlocked view per mode+repo: reopening raises the existing one', () => {
    const status = view('status', '/r');
    const stack = new ViewStack(status);
    const first = view('diff', '/r');
    stack.open(first);
    const second = view('diff', '/r');
    stack.open(second);
    expect(stack.current()).toBe(first);
    expect(stack.all.filter(b => b.mode.name === 'diff').length).toBe(1);
  });

  it('locked views with the same mode coexist (value pinned in name)', () => {
    const status = view('status', '/r');
    const stack = new ViewStack(status);
    const revA = view('revision', '/r', true, 'aaa');
    const revB = view('revision', '/r', true, 'bbb');
    stack.open(revA);
    stack.open(revB);
    expect(stack.all.filter(b => b.mode.name === 'revision').length).toBe(2);
    expect(stack.current()).toBe(revB);
  });

  it('q bury pops to the previous view; C-u q closes; C-u C-u q closes all project views', () => {
    const status = view('status', '/r');
    const stack = new ViewStack(status);
    const diff = view('diff', '/r');
    const log = view('log', '/r');
    const otherRepo = view('diff', '/other');
    stack.open(diff);
    stack.open(log);
    stack.open(otherRepo);

    expect(stack.bury()).toBe(log); // back from other-repo view
    expect(stack.bury()).toBe(diff);

    stack.open(log);
    expect(stack.closeCurrent()).toBe(diff); // C-u q closed log
    expect(stack.all.includes(log)).toBe(false);

    const closed = stack.closeRepoViews('/r'); // C-u C-u q
    expect(closed).toBe(1); // diff; status hub remains
    expect(stack.all).toEqual([status]);
  });

  it('uniqueness enforcement removes duplicate unlocked views', () => {
    const status = view('status', '/r');
    const stack = new ViewStack(status);
    stack.open(view('diff', '/r'));
    (stack as unknown as { stack: MagitBuffer[] }).stack.push(view('diff', '/r'));
    stack.enforceUniqueness();
    expect(stack.all.filter(b => b.mode.name === 'diff').length).toBe(1);
  });
});
