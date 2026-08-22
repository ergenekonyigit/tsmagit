// Transient-style popup menus, port of magit-transient / edamagit src/menu/menu.ts
import { MagitSection } from '../ui/buffer';
import { IO } from './io';

export interface MenuCommand {
  key: string;
  description: string;
  run: () => Promise<any> | any;
}

export class TransientMenu {
  constructor(public title: string, public commands: MenuCommand[], public columns: number = 2) {}

  /** Render the menu as a transient popup overlay text. */
  render(): string {
    const lines: string[] = [];
    lines.push(`-- ${this.title} ${'-'.repeat(Math.max(3, 60 - this.title.length))}`);
    const cmds = [...this.commands];
    for (let i = 0; i < cmds.length; i += this.columns) {
      const row = cmds.slice(i, i + this.columns).map(c =>
        ` ${c.key.padEnd(4)}${c.description}`.padEnd(36)
      ).join('');
      lines.push(row);
    }
    return lines.join('\n');
  }

  find(key: string): MenuCommand | undefined { return this.commands.find(c => c.key === key); }
}

/** Simple key-menu like edamagit's PickMenu: shows options, user presses a letter/number. */
export async function showPickMenu<T>(
  io: IO,
  items: Array<{ label: string; description?: string; meta: T }>,
  prompt: string
): Promise<T | undefined> {
  const lines: string[] = [prompt];
  items.forEach((item, i) => {
    const key = pickKey(i);
    lines.push(` ${key}  ${item.label}${item.description ? ' ' + item.description : ''}`);
  });
  io.setStatus(lines.join('\n') + '\nSelection: ');
  const key = await io.readKey();
  io.clearStatus();
  if (key === 'q' || key === '\x1b') return undefined;
  const idx = items.findIndex((_, i) => pickKey(i) === key);
  return idx >= 0 ? items[idx].meta : undefined;
}

export async function showPickMenuWithFreeform<T>(
  io: IO,
  items: Array<{ label: string; description?: string; meta: T }>,
  prompt: string
): Promise<T> {
  const picked = await showPickMenu(io, items, prompt);
  if (picked !== undefined) return picked as T;
  // freeform input
  return (await io.prompt(prompt)) as T;
}

export function pickKey(i: number): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  if (i < letters.length) return letters[i];
  return String(i - letters.length);
}

// helper to build a section out of a menu (for help view)
export function menuToSection(title: string, commands: MenuCommand[]): MagitSection {
  const s = new MagitSection(title, 'menu');
  commands.forEach(c => s.addLine(`${c.key.padEnd(4)} ${c.description}`));
  return s;
}
