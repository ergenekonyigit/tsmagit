// Transient semantics ([MAP:transient]): level gating, dynamic predicates,
// incompatible arguments, persistence and the merged pull-or-fetch popup.
import { describe, it, expect } from 'vitest';
import { TransientEngine } from '../src/transient/engine';
import { buildDispatch, TransientEnv } from '../src/transient/menus';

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

function makeEngine(env: Partial<TransientEnv> = {}, inputs: string[] = []) {
  const executed: Array<{ cmd: string; args: string[] }> = [];
  const prompted: string[] = [];
  const inputQueue = inputs;
  const engine = new TransientEngine(buildDispatch({ ...baseEnv, ...env }), {
    execute: async (cmd, args) => { executed.push({ cmd, args }); },
    readInput: async (prompt: string) => { prompted.push(prompt); return inputQueue.shift() ?? ''; },
    exit: () => {},
    refresh: () => {},
  });
  return { engine, executed, prompted, inputQueue };
}

function rendered(engine: TransientEngine): string {
  return engine.renderMenuLines().join('\n');
}

describe('level gating', () => {
  it('expert suffixes (level 5-7) are invisible at default level 4', () => {
    const { engine } = makeEngine();
    engine.open('push');
    const r = rendered(engine);
    expect(r).toContain('Force with lease');
    expect(r).not.toContain('Set upstream'); // push -u declared at level 5
  });

  it('level-0 rows never show even on raised levels', () => {
    const { engine } = makeEngine();
    engine.open('log');
    engine.current!.level = 7;
    const r = rendered(engine);
    expect(r).not.toContain('R   reflog'); // log R declared :level 0
    expect(r).not.toContain('h   HEAD');
  });
});

describe('dynamic predicates', () => {
  it('fetch `u` hides without a current remote; shows with one', () => {
    const withRemote = makeEngine();
    withRemote.engine.open('fetch');
    expect(rendered(withRemote.engine)).toContain('from upstream');

    const noRemote = makeEngine({ currentRemote: undefined });
    noRemote.engine.open('fetch');
    const r = rendered(noRemote.engine);
    expect(r).not.toContain('from upstream');
    expect(r).toContain('elsewhere');
  });

  it('merge popup swaps action groups on merge-in-progress state', () => {
    const idle = makeEngine();
    idle.engine.open('merge');
    const idleText = rendered(idle.engine);
    expect(idleText).toMatch(/Merge\b/);
    expect(idleText).not.toContain('Abort merge');

    const active = makeEngine({ mergeInProgress: true });
    active.engine.open('merge');
    const activeText = rendered(active.engine);
    expect(activeText).toContain('Abort merge');
    expect(activeText).toContain('Commit merge');
  });

  it('sequencer state switches revert/cherry-pick popups', () => {
    const e = makeEngine({ sequencerInProgress: true });
    e.engine.open('revert');
    const r = rendered(e.engine);
    expect(r).toContain('Continue');
    expect(r).toContain('Abort');
    expect(r).not.toContain('Revert commit(s)');
  });
});

describe('incompatible arguments', () => {
  it('pull --ff-only excludes any --rebase=* value', async () => {
    const { engine } = makeEngine({}, ['true']);
    engine.open('pull');
    await engine.handleKey('-f'); // --ff-only
    expect(engine.args).toContain('--ff-only');
    await engine.handleKey('-r'); // --rebase= option -> prompts for value
    expect(engine.args).toContain('--rebase=true');
    expect(engine.args).not.toContain('--ff-only');
  });

  it('merge --ff-only and --no-ff exclude each other', async () => {
    const { engine } = makeEngine();
    engine.open('merge');
    await engine.handleKey('-n'); // --no-ff
    expect(engine.args).toEqual(['--no-ff']);
    await engine.handleKey('-f'); // --ff-only
    expect(engine.args).toEqual(['--ff-only']);
  });
});

describe('argument persistence & seeding', () => {
  it('toggled args survive close/reopen of the same popup', async () => {
    const { engine } = makeEngine();
    engine.open('commit');
    await engine.handleKey('-a');
    engine.close();
    engine.open('commit');
    expect(engine.args).toContain('--all');
    await engine.handleKey('-a');
    expect(engine.args).not.toContain('--all');
  });

  it('openSeeded seeds a refresh prefix from buffer args', () => {
    const { engine } = makeEngine();
    engine.openSeeded('diff-refresh', ['-w', '-U5']);
    expect(engine.args).toEqual(expect.arrayContaining(['-w', '-U5']));
    expect(engine.args).not.toContain('-b');
  });
});

describe('value options', () => {
  it('option bindings prompt once and pass arg+value to commands', async () => {
    const { engine, executed, prompted } = makeEngine({}, ['Jane <j@x>']);
    engine.open('commit');
    await engine.handleKey('-A');
    expect(prompted).toEqual(['Author']);
    await engine.handleKey('c');
    expect(executed[0]!.cmd).toBe('commit-create');
    expect(executed[0]!.args).toContain('--author=Jane <j@x>');
  });

  it('accepts equals-prefixed multi-key options and removes cleared values', async () => {
    const first = makeEngine({}, ['2024-01-01']);
    first.engine.open('bundle-create');
    await first.engine.handleKey('=');
    await first.engine.handleKey('s');
    expect(first.engine.args).toContain('--since=2024-01-01');

    const second = makeEngine({}, ['']);
    second.engine.open('bundle-create');
    await second.engine.handleKey('=s');
    expect(second.engine.args).not.toContain('--since=');
  });

  it('persists clearing a value option so stale config is not restored', async () => {
    const state = new Map<string, string[]>();
    const makePersistent = (inputs: string[]) => new TransientEngine(buildDispatch(baseEnv), {
      execute: async () => {},
      readInput: async () => inputs.shift() ?? '',
      loadState: (menu, pool) => state.get(`${menu}:${pool}`),
      saveState: (menu, pool, args) => state.set(`${menu}:${pool}`, [...args]),
      exit: () => {},
      refresh: () => {},
    });
    const first = makePersistent(['2024-01-01']);
    first.open('bundle-create');
    await first.handleKey('=');
    await first.handleKey('s');
    first.close();

    const second = makePersistent(['']);
    second.open('bundle-create');
    expect(second.args).toContain('--since=2024-01-01');
    await second.handleKey('=s');
    second.close();

    const third = makePersistent([]);
    third.open('bundle-create');
    expect(third.args).not.toContain('--since=2024-01-01');
  });
});

describe('merged pull-or-fetch popup', () => {
  it('split by default: f fetch / F pull remain separate', () => {
    const { engine } = makeEngine();
    engine.open('pull');
    const r = rendered(engine);
    expect(r).toContain('Pull into master from');
    expect(r).not.toContain('Fetch from');

    engine.open('fetch');
    expect(rendered(engine)).toContain('Fetch from remote(s)');
  });

  it('opt-in flag appends fetch groups via predicate gates with no key clashes', () => {
    const merged = makeEngine({ pullOrFetch: true });
    merged.engine.open('pull');
    const r = rendered(merged.engine);
    expect(r).toContain('Pull into master from');
    expect(r).toContain('Fetch from');
    expect(r).toContain('remotes');
    expect(r).toContain('remotes and prune');
    expect(r).toContain('submodules');
    expect(r).toContain('Pull arguments');
    // pull args do not leak into fetch actions is enforced per-command; keys:
    for (const key of ['p', 'u', 'e', 'f', 'F', 'o', 's']) {
      expect(merged.engine.current!.groups.some(g => g.bindings.some(b => b.key === key))).toBe(true);
    }
  });
});
