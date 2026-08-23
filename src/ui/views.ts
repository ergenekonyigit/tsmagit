// Named views replace Emacs buffers on a single screen ([MAP:views]).
// One unlocked view per mode+repo; locked views pin their value into the
// title. The stack implements bury/kill semantics for q/C-u q/C-u C-u q.
import { MagitBuffer } from './bufferModel';

export interface ViewSpec {
  mode: string;
  title?: string;
  /** Lockable value carried in the view name (e.g. a revision). */
  value?: string;
  locked?: boolean;
}

/** Simplified buffer-name scheme (magit's `%m %M %v %V %t %x`). */
export function bufferName(spec: ViewSpec, repoRoot: string, taken: Set<string>): string {
  const repo = repoRoot.split('/').filter(Boolean).pop() ?? repoRoot;
  const base = spec.locked && spec.value
    ? `*magit-${spec.mode}: ${spec.value}: ${repo}*`
    : `*magit-${spec.mode}: ${repo}*`;
  let name = base;
  for (let i = 2; taken.has(name); i++) name = base.replace(/\*$/, `<${i}>*`);
  return name;
}

export class ViewStack {
  /** Bottom..top; index 0 is the status hub and can never be closed. */
  private stack: MagitBuffer[] = [];

  constructor(public status: MagitBuffer) {
    this.stack.push(status);
  }

  get all(): readonly MagitBuffer[] { return this.stack; }

  current(): MagitBuffer { return this.stack[this.stack.length - 1]!; }

  findUnlocked(mode: string, repoRoot: string): MagitBuffer | undefined {
    return [...this.stack].reverse().find(b =>
      b.mode.name === mode && b.repoRoot === repoRoot && !(b.meta.locked as boolean));
  }

  /** Open a view: raises an existing unlocked same-mode+repo view, else pushes. */
  open(buffer: MagitBuffer): MagitBuffer {
    if (!buffer.meta.locked) {
      const existing = this.findUnlocked(buffer.mode.name, buffer.repoRoot);
      if (existing && existing !== buffer) return this.raise(existing);
    }
    const idx = this.stack.indexOf(buffer);
    if (idx >= 0) return this.raise(buffer);
    this.stack.push(buffer);
    return buffer;
  }

  raise(buffer: MagitBuffer): MagitBuffer {
    const idx = this.stack.indexOf(buffer);
    if (idx >= 0) this.stack.splice(idx, 1);
    this.stack.push(buffer);
    return buffer;
  }

  /** `q`: bury — pop to the previous view (status hub sits at the bottom). */
  bury(): MagitBuffer {
    if (this.stack.length > 1) this.stack.pop();
    return this.current();
  }

  /** `C-u q`: close (kill) the current view and reveal what is below. */
  closeCurrent(): MagitBuffer {
    if (this.stack.length > 1) this.stack.pop();
    return this.current();
  }

  /** `C-u C-u q`: close all project views; the status hub remains. */
  closeRepoViews(repoRoot: string): number {
    const before = this.stack.length;
    this.stack = this.stack.filter(b => b === this.status || b.repoRoot !== repoRoot);
    return before - this.stack.length;
  }

  /** Registry rule: at most one unlocked view per mode+repo. */
  enforceUniqueness(): void {
    const seen = new Set<string>();
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const b = this.stack[i]!;
      if (b === this.status) continue;
      const key = `${b.repoRoot}\u0000${b.mode.name}\u0000${b.meta.locked ? '' : 'unlocked'}`;
      if (b.meta.locked !== true && seen.has(key)) this.stack.splice(i, 1);
      seen.add(key);
    }
  }

  remove(buffer: MagitBuffer): void {
    const idx = this.stack.indexOf(buffer);
    if (idx > 0) this.stack.splice(idx, 1);
  }
}
