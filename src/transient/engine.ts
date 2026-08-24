// Transient menu engine: port of magit-transient.el behavior.
// A transient is a key-value popup: keys map to commands, submenus, or
// toggleable arguments (--flags). ESC/q cancels. Executing a command exits.
// Level semantics: a binding is visible iff its level <= the menu's current
// level (default 4). Predicates gate bindings/groups dynamically;
// `incompatible` declarations enforce argument mutual exclusion. Argument
// sets persist per popup across invocations (buffer-variable analog).

export type Binding =
  | { kind: 'command'; key: string; description: string; command: string; args?: string[]; level?: number; when?: () => boolean }
  | { kind: 'submenu'; key: string; description: string; menu: string; level?: number; when?: () => boolean }
  | { kind: 'argument'; key: string; description: string; arg: string; on?: boolean; level?: number; when?: () => boolean }
  | { kind: 'option'; key: string; description: string; arg: string; level?: number; when?: () => boolean }
  | { kind: 'variable'; key: string; description: string; variable: string; level?: number; when?: () => boolean };

export interface MenuGroup {
  title?: string;
  columns: number; // number of visual columns
  bindings: Binding[];
  /** Group hidden entirely when the predicate returns false. */
  when?: () => boolean;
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
  execute: (command: string, args: string[], input?: string) => void | Promise<void>;
  /** Read a line of input from the user */
  readInput: (prompt: string, defaultValue?: string) => Promise<string>;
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
  /** Persisted argument sets keyed by popup name (survive close()). */
  private savedArgs = new Map<string, Map<string, boolean>>();
  /** Persisted value options keyed by popup then arg prefix. */
  private savedOptions = new Map<string, Map<string, string>>();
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

  private savedFor(menu: Menu): Map<string, boolean> {
    let m = this.savedArgs.get(menu.name);
    if (!m) { m = new Map(); this.savedArgs.set(menu.name, m); }
    return m;
  }

  /** Open a menu (e.g. dispatch via '?', or a prefix like 'b'). */
  open(name: string): void {
    const menus = this.resolveMenus();
    const menu = menus[name];
    if (!menu) { this.statusMessage = `no such menu: ${name}`; return; }
    this.stack = [menu];
    this.active = true;
    // seed default-on arguments once (:value analog, e.g. commit -v)
    const saved = this.savedFor(menu);
    for (const g of menu.groups) {
      for (const b of g.bindings) {
        if (b.kind === 'argument' && b.on && !saved.has(b.arg)) saved.set(b.arg, true);
      }
    }
  }

  /** Open a refresh-style prefix seeded from args active in a target buffer. */
  openSeeded(name: string, seedArgs: string[]): void {
    this.open(name);
    if (!this.current) return;
    const saved = this.savedFor(this.current);
    for (const g of this.current.groups) {
      for (const b of g.bindings) {
        if (b.kind === 'argument') saved.set(b.arg, seedArgs.includes(b.arg));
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
    const out: string[] = [];
    for (const [arg, on] of this.savedFor(menu)) if (on) out.push(arg);
    for (const [prefix, value] of this.savedOptions.get(menu.name) ?? []) out.push(`${prefix}${value}`);
    return out;
  }

  /** Args of an arbitrary popup (for seeding readers). */
  argsOf(menuName: string): string[] {
    const out: string[] = [];
    for (const [arg, on] of this.savedArgs.get(menuName) ?? []) if (on) out.push(arg);
    for (const [prefix, value] of this.savedOptions.get(menuName) ?? []) out.push(`${prefix}${value}`);
    return out;
  }

  async handleKey(id: string): Promise<void> {
    if (!this.active) return;
    const menu = this.current!;
    // argument keys are multi-char ("-a"); support pending-prefix matching:
    // a lone '-' waits for the next char to form '-X'.
    if (this.pendingArg) {
      const combo = this.pendingArg + id;
      this.pendingArg = '';
      for (const g of menu.groups) {
        for (const b of g.bindings) {
          if (b.kind === 'argument' && b.key === combo && visibleBinding(b, menu.level ?? DEFAULT_LEVEL)) {
            await this.handleKey(combo);
            return;
          }
        }
      }
      this.statusMessage = `no argument ${combo}`;
      return;
    }
    if (id === '-' && menu.groups.some(g => g.bindings.some(b => b.kind === 'argument' && b.key.startsWith('--') === false && b.key.length === 2))) {
      this.pendingArg = '-';
      return;
    }
    const level = menu.level ?? DEFAULT_LEVEL;
    for (const g of menu.groups) {
      if (g.when && !g.when()) continue;
      for (const b of g.bindings) {
        if (b.key !== id || !visibleBinding(b, level)) continue;
        switch (b.kind) {
          case 'command':
            await this.runCommand(b.command, b.args ?? []);
            return;
          case 'submenu': {
            const sub = this.resolveMenus()[b.menu];
            if (!sub) { this.statusMessage = `no such menu: ${b.menu}`; return; }
            this.stack.push(sub);
            return;
          }
          case 'argument': {
            const saved = this.savedFor(menu);
            const on = !saved.get(b.arg);
            this.applyIncompatibles(menu, b.arg, on);
            saved.set(b.arg, on);
            this.statusMessage = on ? `[on] ${b.arg}` : `[off] ${b.arg}`;
            return;
          }
          case 'option': {
            const value = await this.hooks.readInput(b.description, this.savedOptions.get(menu.name)?.get(b.arg));
            if (value === '') { this.statusMessage = `[cleared] ${b.arg}`; return; }
            let opts = this.savedOptions.get(menu.name);
            if (!opts) { opts = new Map(); this.savedOptions.set(menu.name, opts); }
            opts.set(b.arg, value);
            this.applyIncompatibles(menu, b.arg, true);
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
  private applyIncompatibles(menu: Menu, arg: string, turningOn: boolean): void {
    if (!turningOn || !menu.incompatible) return;
    const saved = this.savedFor(menu);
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

  private async runCommand(command: string, args: string[]): Promise<void> {
    const allArgs = [...this.args, ...args];
    this.close();
    try {
      await this.hooks.execute(command, allArgs);
      await this.hooks.refresh();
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
    const blocks: Binding[][] = [];
    for (const g of groups) {
      if (g.title) blocks.push([{ kind: 'command', key: '', description: g.title, command: '' }]);
      const vis = g.bindings.filter(b => visibleBinding(b, level));
      const cols: Binding[][] = Array.from({ length: g.columns }, () => []);
      vis.forEach((b, i) => cols[Math.floor(i / rows)]!.push(b));
      blocks.push(...cols);
    }
    const maxRows = Math.max(...blocks.map(b => b.length), rows);
    const widths: number[] = [];
    for (let c = 0; c < blocks.length; c++) {
      let w = 0;
      for (const b of blocks[c] ?? []) {
        const l = `${b.key} ${this.describeBinding(b)}`;
        if (l.length > w) w = l.length;
      }
      widths[c] = w;
    }
    for (let r = 0; r < maxRows; r++) {
      const parts: string[] = [];
      for (let c = 0; c < blocks.length; c++) {
        const b = blocks[c]?.[r];
        const w = widths[c] ?? 0;
        parts.push(b ? `${b.key.padEnd(4)}${this.describeBinding(b)}`.padEnd(w + 4) : ' '.repeat(w + 4));
      }
      lines.push(parts.join('').replace(/\s+$/, ''));
    }
    return lines;
  }

  private describeBinding(b: Binding): string {
    if (b.kind !== 'option') return b.description;
    const v = this.savedOptions.get(this.current!.name)?.get(b.arg);
    return v ? `${b.description} [${v}]` : b.description;
  }
}
