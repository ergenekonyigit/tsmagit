// Transient menu engine: port of magit-transient.el behavior.
// A transient is a key-value popup: keys map to commands, submenus, or
// toggleable arguments (--flags). ESC/q cancels. Executing a command exits.

export type Binding =
  | { kind: 'command'; key: string; description: string; command: string; args?: string[] }
  | { kind: 'submenu'; key: string; description: string; menu: string }
  | { kind: 'argument'; key: string; description: string; arg: string; on?: boolean }
  | { kind: 'variable'; key: string; description: string; variable: string };

export interface MenuGroup {
  title?: string;
  columns: number; // number of visual columns
  bindings: Binding[];
}

export interface Menu {
  name: string;
  title: string;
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

export class TransientEngine {
  private stack: Menu[] = [];
  private argsSet = new Map<string, boolean>();
  active = false;
  statusMessage = '';
  private pendingArg = '';

  constructor(
    private menus: Record<string, Menu>,
    private hooks: TransientHooks,
  ) {}

  get current(): Menu | undefined { return this.stack[this.stack.length - 1]; }
  get currentName(): string | undefined { return this.current?.name; }

  /** Open a menu (e.g. dispatch via '?', or a prefix like 'b'). */
  open(name: string): void {
    const menu = this.menus[name];
    if (!menu) { this.statusMessage = `no such menu: ${name}`; return; }
    this.stack.push(menu);
    this.active = true;
  }

  close(): void {
    this.stack = [];
    this.active = false;
    this.argsSet.clear();
    this.hooks.exit();
  }

  get args(): string[] {
    const out: string[] = [];
    this.argsSet.forEach((on, arg) => { if (on) out.push(arg); });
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
          if (b.kind === 'argument' && b.key === combo) {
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
    for (const g of menu.groups) {
      for (const b of g.bindings) {
        if (b.key !== id) continue;
        switch (b.kind) {
          case 'command':
            await this.runCommand(b.command, b.args ?? []);
            return;
          case 'submenu': {
            const sub = this.menus[b.menu];
            if (!sub) { this.statusMessage = `no such menu: ${b.menu}`; return; }
            this.stack.push(sub);
            return;
          }
          case 'argument': {
            const on = !this.argsSet.get(b.arg);
            this.argsSet.set(b.arg, on);
            this.statusMessage = on ? `[on] ${b.arg}` : `[off] ${b.arg}`;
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
    const lines: string[] = [];
    lines.push(` ${menu.title} `);
    // columnize groups
    const groups = menu.groups.filter(g => g.bindings.length);
    const colCount = Math.max(1, ...groups.map(g => g.columns));
    const rows = Math.max(...groups.map(g => Math.ceil(g.bindings.length / g.columns)));
    // build column blocks: flatten each group's bindings into its columns
    const blocks: Binding[][] = [];
    for (const g of groups) {
      const cols: Binding[][] = Array.from({ length: g.columns }, () => []);
      g.bindings.forEach((b, i) => cols[Math.floor(i / rows)]!.push(b));
      blocks.push(...cols);
    }
    const maxRows = Math.max(...blocks.map(b => b.length), rows);
    const widths: number[] = [];
    for (let c = 0; c < blocks.length; c++) {
      let w = 0;
      for (const b of blocks[c]!) {
        const l = `${b.key} ${b.description}`;
        if (l.length > w) w = l.length;
      }
      widths[c] = w;
    }
    for (let r = 0; r < maxRows; r++) {
      const parts: string[] = [];
      for (let c = 0; c < blocks.length; c++) {
        const b = blocks[c]![r];
        const w = widths[c] ?? 0;
        parts.push(b ? `${b.key.padEnd(4)}${b.description}`.padEnd(w + 4) : ' '.repeat(w + 4));
      }
      lines.push(parts.join('').replace(/\s+$/, ''));
    }
    return lines;
  }
}
