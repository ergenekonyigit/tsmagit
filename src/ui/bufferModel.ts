// MagitBuffer: a named view (status/diff/log/refs/stash/commit) with its own
// section root, cursor, scroll and mode-specific keymap. Port of magit-mode.
import { Section, Row, flatten } from './section';
import { Screen } from './screen';
import { resolveFace } from './faces';

export interface BufferMode {
  /** Mode id, e.g. 'status' | 'diff' | 'log' | 'refs' | 'stash' | 'show' */
  name: string;
  /** Human title shown in the header line */
  title: string;
}

export class MagitBuffer {
  root: Section = new Section('root');
  rows: Row[] = [];
  cursor = 0;
  scroll = 0;
  repoRoot = '';
  /** Extra per-buffer data (e.g. diff args, log range) */
  meta: Record<string, unknown> = {};
  /** Per-key bindings specific to this buffer mode; resolved by App first. */
  constructor(public mode: BufferMode, public name: string) {}

  setRoot(root: Section): void {
    this.root = root;
    this.rows = flatten(root);
    this.clampCursor();
  }

  refreshRows(): void {
    this.rows = flatten(this.root);
    this.clampCursor();
  }

  get height(): number { return this.rows.length; }
  currentRow(): Row | undefined { return this.rows[this.cursor]; }

  clampCursor(): void {
    if (this.cursor >= this.rows.length) this.cursor = Math.max(0, this.rows.length - 1);
    if (this.cursor < 0) this.cursor = 0;
  }

  moveCursor(delta: number): void {
    const target = this.cursor + delta;
    if (target < 0 || target >= this.rows.length) return;
    this.cursor = target;
  }

  /** Paint buffer into the screen region [top..bottom), returns cursor screen row or -1 */
  paint(screen: Screen, top: number, bottom: number): number {
    const viewHeight = bottom - top;
    // keep cursor visible
    if (this.cursor < this.scroll) this.scroll = this.cursor;
    if (this.cursor >= this.scroll + viewHeight - 1) this.scroll = this.cursor - viewHeight + 2;
    if (this.scroll < 0) this.scroll = 0;
    let cursorScreenRow = -1;
    for (let i = 0; i < viewHeight - 1; i++) {
      const rowIdx = this.scroll + i;
      const row = this.rows[rowIdx];
      if (!row) { screen.writeLine(top + i, 0, ''); continue; }
      const isCursor = rowIdx === this.cursor;
      const style = resolveFace(row.style);
      if (isCursor) {
        // inverse video via SGR 7 prefix; screen treats unknown escapes as style string
        screen.writeLine(top + i, 0, row.text, { attrs: ['inverse'], ...style });
        cursorScreenRow = top + i;
      } else {
        screen.writeLine(top + i, 0, row.text, style);
      }
    }
    return cursorScreenRow;
  }

  /** Plain text render (for tests & non-tty dump). */
  renderText(maxLines = 1000): string {
    return this.rows.slice(0, maxLines).map(r => r.text).join('\n');
  }
}
