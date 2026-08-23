// Completing-read contract ([MAP:completion]) — interface-concepts rows
// Completion and Confirmation / Additional Completion Options.
import { describe, it, expect } from 'vitest';
import { initCompletion, completionKey, renderCompletion, filterCompletion, CompletingReadOpts } from '../src/ui/completion';

const opts = (over: Partial<CompletingReadOpts> = {}): CompletingReadOpts => ({
  collection: ['main', 'master', 'feature/one', 'feature/two', 'v1.0', 'v2.0'],
  prompt: 'Checkout',
  requireMatch: true,
  ...over,
});

describe('completing read', () => {
  it('default candidate sits preselected on top; RET confirms it', () => {
    const state = initCompletion(opts({ fallbackDefault: 'master' }));
    expect(state.filtered[0]).toBe('master');
    expect(state.selected).toBe(0);
    expect(completionKey(state, opts({ fallbackDefault: 'master' }), 'RET')).toBe('done');
    expect(state.done?.value).toBe('master');
  });

  it('substring typeahead narrows candidates (no fuzzy scoring)', () => {
    const state = initCompletion(opts());
    state.query += 'feat';
    filterCompletion(state, opts());
    expect(state.filtered).toEqual(['feature/one', 'feature/two']);
    // case-insensitive
    const st2 = initCompletion(opts({ collection: ['Main'] }));
    st2.query += 'mai';
    filterCompletion(st2, opts({ collection: ['Main'] }));
    expect(st2.filtered).toEqual(['Main']);
  });

  it('RET with no match aborts the attempt when require-match holds', () => {
    const state = initCompletion(opts());
    state.query = 'zzz';
    filterCompletion(state, opts());
    expect(state.filtered.length).toBe(0);
    expect(completionKey(state, opts(), 'RET')).toBe('continue');
  });

  it('requireMatch=false accepts free input on RET', () => {
    const o = opts({ requireMatch: false });
    const state = initCompletion(o);
    state.query = 'brand-new';
    filterCompletion(state, o);
    completionKey(state, o, 'RET');
    expect(state.done?.value).toBe('brand-new');
  });

  it('Esc and C-g abort deliberately', () => {
    for (const key of ['ESC', 'C-g']) {
      const state = initCompletion(opts());
      expect(completionKey(state, opts(), key)).toBe('abort');
    }
  });

  it('predicate hides candidates (collection+predicate contract)', () => {
    const o = opts({ predicate: c => c.startsWith('v') });
    const state = initCompletion(o);
    expect(state.filtered).toEqual(['v1.0', 'v2.0']);
  });

  it('rendering shows prompt+query, selection marker and overflow note', () => {
    const o = opts();
    const state = initCompletion(o);
    const lines = renderCompletion(state, o, 4);
    expect(lines[0]).toContain('Checkout');
    expect(lines[1]!.startsWith('>')).toBe(true);
    expect(lines.join('\n')).toContain('more');
  });

  it('arrow keys move the preselection', () => {
    const o = opts();
    const state = initCompletion(o);
    completionKey(state, o, '<down>');
    expect(renderCompletion(state, o)[2]!.startsWith('>')).toBe(true);
  });
});
