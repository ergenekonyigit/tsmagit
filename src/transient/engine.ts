// Transient menu engine: port of magit-transient.el behavior.
// A transient is a key-value popup: keys map to commands, submenus, or
// toggleable arguments (--flags). ESC/q cancels. Executing a command exits.
// Level semantics: a binding is visible iff its level <= the menu's current
// level (default 4). Predicates gate bindings/groups dynamically;
// `incompatible` declarations enforce argument mutual exclusion. Argument
// sets persist per popup across invocations (buffer-variable analog).

export type Binding =
  | { kind: 'command'; key: string; description: string; command: string; args?: string[]; level?: number; when?: () => boolean;
      /** Named argument pool this command consumes ([MAP:transient] independent pools). */
      argPool?: string }
  | { kind: 'submenu'; key: string; description: string; menu: string; level?: number; when?: () => boolean }
  | { kind: 'argument'; key: string; description: string; arg: string; on?: boolean; level?: number; when?: () => boolean }
  | { kind: 'option'; key: string; description: string; arg: string; level?: number; when?: () => boolean;
      /** Seeded initial value (:value analog, e.g. fetch-modules --jobs=4). */
      value?: string }
  | { kind: 'variable'; key: string; description: string; variable: string; level?: number; when?: () => boolean };

export interface MenuGroup {
  title?: string;
  columns: number; // number of visual columns
  bindings: Binding[];
  /** Group hidden entirely when the predicate returns false. */
  when?: () => boolean;
  /** Argument pool its argument/option bindings toggle into. */
  pool?: string;
}

export interface Menu {
  name: string;
  title: string;
  /** Current visibility level; default prefix level is 4. */
  level?: number;
  /** Mutually exclusive argument pairs, glob-style (`--rebase=*`). */
  incompatible?: Array<[string, string]>;
  groups: MenuGroup[];
}

export interface TransientHooks {
  /** Execute a command id with args and optional piped input */
  execute: (command: string, args: string[], input?: string) => void | Promise<void | { refreshed?: boolean }>;
  /** Read a line of input from the user */
  readInput: (prompt: string, defaultValue?: string, history?: string[]) => Promise<string>;
  /** Load/save per-menu argument state from the host configuration. */
  loadState?: (menu: string, pool: string) => string[] | undefined;
  saveState?: (menu: string, pool: string, args: string[]) => void;
  loadHistory?: (menu: string, pool: string, arg: string) => string[] | undefined;
  saveHistory?: (menu: string, pool: string, arg: string, history: string[]) => void;
  /** Called when the transient exits */
  exit: () => void;
  /** Called after a command runs (refresh buffers) */
  refresh: () => void | Promise<void>;
}

const DEFAULT_LEVEL = 4;

function visibleBinding(b: Binding, level: number): boolean {
  if (b.level !== undefined && b.level === 0) return false; // never shown
  if ((b.level ?? DEFAULT_LEVEL) > level) return false;
  if (b.when && !b.when()) return false;
  return true;
}

function visibleGroup(g: MenuGroup, level: number): boolean {
  if (g.when && !g.when()) return false;
  return g.bindings.some(b => visibleBinding(b, level));
}

function argMatches(pattern: string, arg: string): boolean {
  if (pattern.endsWith('*')) return arg.startsWith(pattern.slice(0, -1));
  return pattern === arg;
}

export class TransientEngine {
  private stack: Menu[] = [];
  /** Persisted argument sets keyed by popup name (+pool) (survive close()). */
  private savedArgs = new Map<string, Map<string, boolean>>();
  /** Persisted value options keyed by popup name (+pool) then arg prefix. */
  private savedOptions = new Map<string, Map<string, string>>();
  /** Input history is scoped to a popup and option, like transient fields. */
  private inputHistory = new Map<string, string[]>();
  private hydrated = new Set<string>();
  active = false;
  statusMessage = '';
  private pendingArg = '';

  constructor(
    private menus: Record<string, Menu> | (() => Record<string, Menu>),
    private hooks: TransientHooks,
  ) {}

  private resolveMenus(): Record<string, Menu> {
    return typeof this.menus === 'function' ? this.menus() : this.menus;
  }

  get current(): Menu | undefined { return this.stack[this.stack.length - 1]; }
  get currentName(): string | undefined { return this.current?.name; }

  private savedKey(name: string, pool: string): string {
    return pool ? `${name}::${pool}` : name;
  }

  private savedFor(name: string, pool = ''): Map<string, boolean> {
    const key = this.savedKey(name, pool);
    let m = this.savedArgs.get(key);
    if (!m) { m = new Map(); this.savedArgs.set(key, m); }
    return m;
  }

  private optionsFor(name: string, pool = ''): Map<string, string> {
    const key = this.savedKey(name, pool);
    let m = this.savedOptions.get(key);
    if (!m) { m = new Map(); this.savedOptions.set(key, m); }
    return m;
  }

  private historyFor(name: string, pool: string, arg: string): string[] {
    const key = `${this.savedKey(name, pool)}::${arg}`;
    let history = this.inputHistory.get(key);
    if (!history) {
      history = this.hooks.loadHistory?.(name, pool, arg) ?? [];
      this.inputHistory.set(key, history.slice(0, 20));
      history = this.inputHistory.get(key)!;
    }
    return history;
  }

  private hydrate(menu: Menu, pool: string): void {
    const key = this.savedKey(menu.name, pool);
    if (this.hydrated.has(key)) return;
    this.hydrated.add(key);
    const persisted = this.hooks.loadState?.(menu.name, pool);
    if (persisted === undefined) return;
    const saved = this.savedFor(menu.name, pool);
    const options = this.optionsFor(menu.name, pool);
    for (const group of menu.groups) {
      if ((group.pool ?? '') !== pool) continue;
      for (const binding of group.bindings) {
        if (binding.kind === 'argument') saved.set(binding.arg, persisted.includes(binding.arg));
        if (binding.kind === 'option') {
          const value = persisted.find(arg => arg.startsWith(binding.arg));
          if (value !== undefined) options.set(binding.arg, value.slice(binding.arg.length));
        }
      }
    }
  }

  private persist(menu: Menu, pool: string): void {
    this.hooks.saveState?.(menu.name, pool, this.menuArgs(menu, pool));
  }

  private initializeMenu(menu: Menu): void {
    for (const group of menu.groups) {
      const pool = group.pool ?? '';
      this.hydrate(menu, pool);
      for (const binding of group.bindings) {
        if (binding.kind === 'argument' && binding.on && !this.savedFor(menu.name, pool).has(binding.arg)) {
          this.savedFor(menu.name, pool).set(binding.arg, true);
        }
        if (binding.kind === 'option' && binding.value !== undefined && !this.optionsFor(menu.name, pool).has(binding.arg)) {
          this.optionsFor(menu.name, pool).set(binding.arg, binding.value);
        }
      }
    }
  }

  /** Open a menu (e.g. dispatch via '?', or a prefix like 'b'). */
  open(name: string): void {
    const menus = this.resolveMenus();
    const menu = menus[name];
    if (!menu) { this.statusMessage = `no such menu: ${name}`; return; }
    this.stack = [menu];
    this.active = true;
    this.initializeMenu(menu);
  }

  /** Open a refresh-style prefix seeded from args active in a target buffer. */
  openSeeded(name: string, seedArgs: string[]): void {
    this.open(name);
    if (!this.current) return;
    for (const g of this.current.groups) {
      const pool = g.pool ?? '';
      const saved = this.savedFor(this.current.name, pool);
      for (const b of g.bindings) {
        if (b.kind === 'argument') saved.set(b.arg, seedArgs.includes(b.arg));
        if (b.kind === 'option') {
          const value = seedArgs.find(arg => arg.startsWith(b.arg));
          if (value !== undefined) this.optionsFor(this.current.name, pool).set(b.arg, value.slice(b.arg.length));
        }
      }
    }
  }

  close(): void {
    this.stack = [];
    this.active = false;
    this.hooks.exit();
  }

  /** Args active for the current popup: toggles plus filled value options. */
  get args(): string[] {
    const menu = this.current;
    if (!menu) return [];
    return this.menuArgs(menu, '');
  }

  /** Args of one argument pool of a menu (booleans + filled options). */
  private menuArgs(menu: Menu, pool: string): string[] {
    const out: string[] = [];
    for (const [arg, on] of this.savedFor(menu.name, pool)) if (on) out.push(arg);
    for (const [prefix, value] of this.optionsFor(menu.name, pool)) out.push(`${prefix}${value}`);
    return out;
  }

  /** Args of an arbitrary popup (for seeding readers). */
  argsOf(menuName: string): string[] {
    const out: string[] = [];
    for (const [arg, on] of this.savedFor(menuName)) if (on) out.push(arg);
    for (const [prefix, value] of this.optionsFor(menuName)) out.push(`${prefix}${value}`);
    return out;
  }

  async handleKey(id: string): Promise<void> {
    if (!this.active) return;
    const menu = this.current!;
    // Argument keys may be multi-character ("-a", "=s"); support
    // pending-prefix matching for raw terminal input.
    if (this.pendingArg) {
      const combo = this.pendingArg + id;
      this.pendingArg = '';
      for (const g of menu.groups) {
        if (g.when && !g.when()) continue;
        for (const b of g.bindings) {
          if ((b.kind === 'argument' || b.kind === 'option') && b.key === combo && visibleBinding(b, menu.level ?? DEFAULT_LEVEL)) {
            await this.handleKey(combo);
            return;
          }
        }
      }
      if (menu.groups.some(g => g.bindings.some(b =>
        (b.kind === 'argument' || b.kind === 'option') && b.key.startsWith(combo)
        && visibleBinding(b, menu.level ?? DEFAULT_LEVEL)))) {
        this.pendingArg = combo;
        return;
      }
      this.statusMessage = `no argument ${combo}`;
      return;
    }
    if (id.length === 1 && menu.groups.some(g => g.bindings.some(b =>
      (b.kind === 'argument' || b.kind === 'option') && b.key.startsWith(id)
      && b.key.length > 1 && visibleBinding(b, menu.level ?? DEFAULT_LEVEL)))) {
      this.pendingArg = id;
      return;
    }
    const level = menu.level ?? DEFAULT_LEVEL;
    for (const g of menu.groups) {
      if (g.when && !g.when()) continue;
      for (const b of g.bindings) {
        if (b.key !== id || !visibleBinding(b, level)) continue;
        switch (b.kind) {
          case 'command':
            await this.runCommand(b.command, b.args ?? [], b.argPool);
            return;
          case 'submenu': {
            const sub = this.resolveMenus()[b.menu];
            if (!sub) { this.statusMessage = `no such menu: ${b.menu}`; return; }
            this.stack.push(sub);
            this.initializeMenu(sub);
            return;
          }
          case 'argument': {
            const saved = this.savedFor(menu.name, g.pool ?? '');
            const on = !saved.get(b.arg);
            this.applyIncompatibles(menu, b.arg, on, g.pool ?? '');
            saved.set(b.arg, on);
            this.persist(menu, g.pool ?? '');
            this.statusMessage = on ? `[on] ${b.arg}` : `[off] ${b.arg}`;
            return;
          }
          case 'option': {
            const pool = g.pool ?? '';
            const options = this.optionsFor(menu.name, pool);
            const history = this.historyFor(menu.name, pool, b.arg);
            const value = await this.hooks.readInput(b.description, options.get(b.arg), history.slice());
            if (value === '') {
              options.delete(b.arg);
              this.persist(menu, pool);
              this.statusMessage = `[cleared] ${b.arg}`;
              return;
            }
            options.set(b.arg, value);
            history.unshift(value);
            if (history.length > 20) history.length = 20;
            this.hooks.saveHistory?.(menu.name, pool, b.arg, history);
            this.applyIncompatibles(menu, b.arg, true, g.pool ?? '');
            this.persist(menu, pool);
            this.statusMessage = `[${b.arg}${value}]`;
            return;
          }
          case 'variable':
            await this.runCommand('set-variable', [b.variable]);
            return;
        }
      }
    }
    if (id === 'ESC' || id === 'q') { this.close(); return; }
    this.statusMessage = `${menu.name}: no binding for ${id}`;
  }

  /** Enforce :incompatible mutual exclusion on argument toggles. */
  private applyIncompatibles(menu: Menu, arg: string, turningOn: boolean, pool = ''): void {
    if (!turningOn || !menu.incompatible) return;
    const saved = this.savedFor(menu.name, pool);
    for (const [a, b] of menu.incompatible) {
      if (argMatches(a, arg)) {
        for (const other of saved.keys()) {
          if (other !== arg && argMatches(b, other)) saved.set(other, false);
        }
      } else if (argMatches(b, arg)) {
        for (const other of saved.keys()) {
          if (other !== arg && argMatches(a, other)) saved.set(other, false);
        }
      }
    }
  }

  private async runCommand(command: string, args: string[], argPool?: string): Promise<void> {
    const menu = this.current!;
    const allArgs = [...this.menuArgs(menu, argPool ?? ''), ...args];
    this.close();
    try {
      const result = await this.hooks.execute(command, allArgs);
      if (command !== 'display-repository-buffer' && result?.refreshed !== true) await this.hooks.refresh();
    } catch (e) {
      this.statusMessage = `error: ${(e as Error).message}`;
    }
  }

  /** Render the popup as plain lines (for the TUI overlay). */
  renderMenuLines(): string[] {
    const menu = this.current;
    if (!menu) return [];
    const level = menu.level ?? DEFAULT_LEVEL;
    const lines: string[] = [];
    lines.push(` ${menu.title} `);
    // columnize groups
    const groups = menu.groups.filter(g => visibleGroup(g, level));
    const colCount = Math.max(1, ...groups.map(g => g.columns));
    void colCount;
    const rows = Math.max(...groups.map(g => Math.ceil(g.bindings.filter(b => visibleBinding(b, level)).length / g.columns)), 1);
    // build column blocks: flatten each group's bindings into its columns
    type RenderBinding = { binding: Binding; pool: string };
    const blocks: RenderBinding[][] = [];
    for (const g of groups) {
      if (g.title) {
        blocks.push([{ binding: { kind: 'command', key: '', description: g.title, command: '' }, pool: '' }]);
      }
      const vis = g.bindings.filter(b => visibleBinding(b, level));
      const pool = g.pool ?? '';
      const cols: RenderBinding[][] = Array.from({ length: g.columns }, () => []);
      vis.forEach((b, i) => cols[Math.floor(i / rows)]!.push({ binding: b, pool }));
      blocks.push(...cols);
    }
    const maxRows = Math.max(...blocks.map(b => b.length), rows);
    const widths: number[] = [];
    for (let c = 0; c < blocks.length; c++) {
      let w = 0;
      for (const item of blocks[c] ?? []) {
        const l = `${item.binding.key} ${this.describeBinding(item.binding, item.pool)}`;
        if (l.length > w) w = l.length;
      }
      widths[c] = w;
    }
    for (let r = 0; r < maxRows; r++) {
      const parts: string[] = [];
      for (let c = 0; c < blocks.length; c++) {
        const item = blocks[c]?.[r];
        const w = widths[c] ?? 0;
        parts.push(item
          ? `${item.binding.key.padEnd(4)}${this.describeBinding(item.binding, item.pool)}`.padEnd(w + 4)
          : ' '.repeat(w + 4));
      }
      lines.push(parts.join('').replace(/\s+$/, ''));
    }
    return lines;
  }

  private describeBinding(b: Binding, pool = ''): string {
    if (b.kind !== 'option') return b.description;
    const v = this.optionsFor(this.current!.name, pool).get(b.arg);
    return v ? `${b.description} [${v}]` : b.description;
  }
}
