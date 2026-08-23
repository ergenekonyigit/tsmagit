// Confirmation framework ([MAP:confirm]) — interface-concepts row Action
// Confirmation: wordings, symbol gating, two-tier UX, multi-item render.
import { describe, it, expect } from 'vitest';
import { confirmAction, ConfirmConfig, ConfirmUi, generatedWording,
  defaultConfirmConfig } from '../src/ui/confirm';

function fakeUi(answer: boolean): { ui: ConfirmUi; prompts: string[]; typed: string[] } {
  const prompts: string[] = [];
  const typed: string[] = [];
  return {
    prompts,
    typed,
    ui: {
      confirm: async p => { prompts.push(p); return answer; },
      typedConfirm: async p => { typed.push(p); return answer; },
      setStatus: () => {},
    },
  };
}

describe('confirmation framework', () => {
  it('single-item asks use `<Prompt>? ` wording', async () => {
    const f = fakeUi(true);
    const ok = await confirmAction(f.ui, defaultConfirmConfig(), { action: 'discard', prompt: 'Discard hunk' });
    expect(ok).toBe(true);
    expect(f.prompts).toEqual(['Discard hunk? ']);
  });

  it('symbol-generated prompts capitalize and de-hyphenate', async () => {
    const f = fakeUi(true);
    await confirmAction(f.ui, defaultConfirmConfig(), { action: 'kill-process' });
    expect(f.prompts).toEqual(['Kill process? ']);
    expect(generatedWording('stage-all-changes')).toBe('Stage all changes');
  });

  it('multi-item asks render item list, blank line, plural form; decline aborts batch', async () => {
    const f = fakeUi(false);
    const cfg = defaultConfirmConfig();
    const ok = await confirmAction(f.ui, cfg, {
      action: 'discard',
      prompt: 'Discard changes in "a.txt"',
      pluralPrompt: 'Discard changes in %d files',
      items: ['a.txt', 'b.txt'],
    });
    expect(ok).toBe(false);
    expect(f.prompts[0]).toBe('a.txt\nb.txt\n\nDiscard changes in 2 files? ');
  });

  it('confirm-files wrapper quotes single files and counts multiples', async () => {
    const one = fakeUi(true);
    await confirmAction(one.ui, defaultConfirmConfig(), { prompt: 'Delete', files: ['x.log'] });
    expect(one.prompts[0]).toBe('Delete "x.log"? ');

    const many = fakeUi(true);
    await confirmAction(many.ui, defaultConfirmConfig(), { prompt: 'Delete', files: ['a', 'b'] });
    expect(many.prompts[0]).toBe('Delete 2 files? ');
  });

  it('magit-no-confirm analog skips the gate for listed action symbols', async () => {
    const f = fakeUi(false);
    const cfg: ConfirmConfig = defaultConfirmConfig();
    // default skip-set is exactly (set-and-push)
    expect(await confirmAction(f.ui, cfg, { action: 'set-and-push', prompt: 'Really push' })).toBe(true);
    expect(f.prompts).toHaveLength(0);
    expect(await confirmAction(f.ui, cfg, { action: 'discard', prompt: 'Discard hunk' })).toBe(false);
  });

  it('slow-confirm list escalates to typed yes/no', async () => {
    const f = fakeUi(true);
    const cfg = defaultConfirmConfig(); // slowConfirm defaults to (drop-stashes)
    await confirmAction(f.ui, cfg, { action: 'drop-stashes', prompt: 'Drop stash@{0}' });
    expect(f.typed).toEqual(['Drop stash@{0}? ']);
    expect(f.prompts).toHaveLength(0);
  });
});
