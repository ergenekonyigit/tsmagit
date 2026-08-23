import { describe, it, expect } from 'vitest';
import { TransientEngine } from '../src/transient/engine';
import { buildDispatch, TransientEnv } from '../src/transient/menus';

interface FakeCtx {
  executed: Array<{ cmd: string; args: string[] }>;
  inputQueue: string[];
  prompted: string[];
}

const baseEnv: TransientEnv = {
  currentBranch: 'master',
  currentRemote: 'origin',
  mergeInProgress: false,
  rebaseInProgress: false,
  sequencerInProgress: false,
  amInProgress: false,
  bisectInProgress: false,
  pullOrFetch: false,
};

function makeEngine(env: Partial<TransientEnv> = {}) {
  const fake: FakeCtx = { executed: [], inputQueue: ['answer'], prompted: [] };
  const commands: Record<string, (cmd: string, args: string[], input?: string) => void> = {
    'refresh': () => fake.executed.push({ cmd: 'refresh', args: [] }),
    'stash-pop': () => fake.executed.push({ cmd: 'stash-pop', args: [] }),
    'branch-create': (_c, _a, input) => { fake.prompted.push('branch name'); fake.executed.push({ cmd: 'branch-create', args: [input ?? ''] }); },
    'commit-create': (_c, args) => fake.executed.push({ cmd: 'commit-create', args }),
  };
  const engine = new TransientEngine(buildDispatch({ ...baseEnv, ...env }), {
    execute: (id, args, input) => commands[id]?.(id, args, input),
    readInput: async (prompt: string, _def?: string) => { fake.prompted.push(prompt); return fake.inputQueue.shift() ?? ''; },
    exit: () => {},
    refresh: () => {},
  });
  return { engine, fake };
}

describe('TransientEngine', () => {
  it('starts inactive', () => {
    const { engine } = makeEngine();
    expect(engine.active).toBe(false);
  });

  it('executes direct command from dispatch menu', async () => {
    const { engine, fake } = makeEngine();
    await engine.open('dispatch');
    await engine.handleKey('g');
    expect(engine.active).toBe(false);
    expect(fake.executed).toEqual([{ cmd: 'refresh', args: [] }]);
  });

  it('enters submenu and executes nested command', async () => {
    const { engine, fake } = makeEngine();
    await engine.open('dispatch');
    await engine.handleKey('z'); // enter stash menu
    expect(engine.active).toBe(true);
    expect(engine.currentName).toBe('stash');
    await engine.handleKey('p'); // pop
    expect(fake.executed).toEqual([{ cmd: 'stash-pop', args: [] }]);
    expect(engine.active).toBe(false);
  });

  it('ESC cancels menu', async () => {
    const { engine } = makeEngine();
    await engine.open('dispatch');
    await engine.handleKey('b');
    expect(engine.currentName).toBe('branch');
    await engine.handleKey('ESC');
    expect(engine.active).toBe(false);
  });

  it('q cancels menu too (magit convention inside transients)', async () => {
    const { engine } = makeEngine();
    await engine.open('dispatch');
    await engine.handleKey('b');
    await engine.handleKey('q');
    expect(engine.active).toBe(false);
  });

  it('unknown key flashes without exiting', async () => {
    const { engine, fake } = makeEngine();
    await engine.open('dispatch');
    await engine.handleKey('z');
    await engine.handleKey('Ω');
    expect(fake.executed).toHaveLength(0);
    expect(engine.active).toBe(true);
  });

  it('toggles argument switches and passes them to command', async () => {
    const { engine, fake } = makeEngine();
    await engine.open('commit'); // commit menu
    await engine.handleKey('-a'); // toggle --all argument
    expect(engine.args).toContain('--all');
    // untoggle
    await engine.handleKey('-a');
    expect(engine.args).not.toContain('--all');
    await engine.handleKey('-a');
    await engine.handleKey('c'); // commit create
    expect(fake.executed[0]!.cmd).toBe('commit-create');
    expect(fake.executed[0]!.args).toContain('--all');
  });

  it('describes current menu as rendered lines with columns', async () => {
    const { engine } = makeEngine();
    await engine.open('stash');
    const lines = engine.renderMenuLines();
    expect(lines.join('\n')).toMatch(/Stashing/);
    expect(lines.join('\n')).toMatch(/\bz\s+both/); // z both -> magit-stash-both
  });
});
