// MagitBuffer: a named view (status/diff/log/refs/stash/commit) with its own
// section root, cursor, scroll and mode-specific keymap. Port of magit-mode.
import { Section, Row, flatten } from './section';
import { Screen } from './screen';
import { resolveFace } from './faces';

export interface BufferMode {
  /** Mode id, e.g. 'status' | 'diff' | 'log' | 'refs' | 'stash' | 'process' */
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
  meta: Record<string, unknown> = {};
  /** Mark anchoring the region (row index); undefined = no region. */
  mark?: number;

  constructor(public mode: BufferMode, public name: string) {}

  setRoot(root: Section): void {
    const oldVisibility = this.visibilityByPath(this.root);
    this.root = root;
    this.applyVisibilityByPath(root, oldVisibility);
    this.rows = flatten(root);
    this.clampCursor();
  }

  /** Preserve user-collapsed sections across a refresh by structural path. */
  private visibilityByPath(root: Section): Map<string, boolean> {
    const out = new Map<string, boolean>();
    const walk = (section: Section, path: string) => {
      out.set(path, section.hidden);
      section.children.forEach((child, index) => walk(child, `${path}/${index}:${child.type}`));
    };
    walk(root, `0:${root.type}`);
    return out;
  }

  private applyVisibilityByPath(root: Section, old: Map<string, boolean>): void {
    const walk = (section: Section, path: string) => {
      const previous = old.get(path);
      if (previous !== undefined) section.hidden = previous;
      section.children.forEach((child, index) => walk(child, `${path}/${index}:${child.type}`));
    };
    walk(root, `0:${root.type}`);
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

  // ---------- region / selection (port of magit's region over sections) ----------

  setMark(): void { this.mark = this.cursor; }
  clearMark(): void { this.mark = undefined; }
  exchangePointAndMark(): void {
    if (this.mark === undefined) { this.setMark(); return; }
    const m = this.mark;
    this.mark = this.cursor;
    this.cursor = m;
    this.clampCursor();
  }

  hasRegion(): boolean {
    return this.mark !== undefined && this.mark !== this.cursor;
  }

  /** Inclusive row range covered by the region. */
  regionRange(): { from: number; to: number } | undefined {
    if (!this.hasRegion()) return undefined;
    const a = this.mark!, b = this.cursor;
    return { from: Math.min(a, b), to: Math.max(a, b) };
  }

  /**
   * Sections selected by the region (magit-region-sections port): the region
   * must begin and end on sibling headings of one type; anything else is not
   * a valid section selection and commands fall back to acting at point.
   */
  siblingSectionsInRegion(): { sections: Section[] } | { error: string } {
    const range = this.regionRange();
    if (!range) return { error: 'No region' };
    // both endpoints must sit on a section heading row
    const startRow = this.rows[range.from]!;
    const endRow = this.rows[range.to]!;
    if (!startRow.sectionStart || !endRow.sectionStart) {
      return { error: 'Region does not begin and end on section headings' };
    }
    const s0 = startRow.section;
    const s1 = endRow.section;
    if (s0.isRoot || s1.isRoot || s0.parent !== s1.parent || s0.type !== s1.type) {
      return { error: 'Region does not select sibling sections of one type' };
    }
    const parent = s0.parent!;
    const i0 = parent.children.indexOf(s0);
    const i1 = parent.children.indexOf(s1);
    const lo = Math.min(i0, i1), hi = Math.max(i0, i1);
    const sections = parent.children.slice(lo, hi + 1);
    // selection must include the section at point (or one of its ancestors)
    const at = this.currentRow()?.section ?? s0;
    const includesAt = (sec: Section | undefined): boolean => {
      for (let x = sec; x && !x.isRoot; x = x.parent) {
        if (sections.includes(x)) return true;
      }
      return false;
    };
    if (!includesAt(at)) {
      return { error: 'Selection must include the section at point' };
    }
    return { sections };
  }

  /** Paint buffer into the screen region [top..bottom), returns cursor screen row or -1 */
  paint(screen: Screen, top: number, bottom: number): number {
    const viewHeight = bottom - top;
    // keep cursor visible
    if (this.cursor < this.scroll) this.scroll = this.cursor;
    if (this.cursor >= this.scroll + viewHeight - 1) this.scroll = this.cursor - viewHeight + 2;
    if (this.scroll < 0) this.scroll = 0;
    const range = this.regionRange();
    let cursorScreenRow = -1;
    for (let i = 0; i < viewHeight - 1; i++) {
      const rowIdx = this.scroll + i;
      const row = this.rows[rowIdx];
      if (!row) { screen.writeLine(top + i, 0, ''); continue; }
      const isCursor = rowIdx === this.cursor;
      const inRegion = range !== undefined && rowIdx >= range.from && rowIdx <= range.to;
      let text = row.text;
      // ellipsis indicator on collapsed sections that hide content
      if (isCollapsedIndicator(row)) text = `${text} ...`;
      text += headingChildCountSuffix(row);
      const style = resolveFace(row.style);
      if (isCursor) {
        screen.writeLine(top + i, 0, text, { attrs: ['inverse'], ...style });
        cursorScreenRow = top + i;
      } else if (inRegion) {
        screen.writeLine(top + i, 0, text, { bg: 'blue', ...style });
      } else {
        screen.writeLine(top + i, 0, text, style);
      }
    }
    return cursorScreenRow;
  }

  /** Plain text render (for tests & non-tty dump). */
  renderText(maxLines = 1000): string {
    return this.rows.slice(0, maxLines).map(r => r.text).join('\n');
  }
}

/** magit-section-show-child-count analog: append `[N]` to section headings. */
let showChildCount = false;
export function setShowChildCount(v: boolean): void { showChildCount = v; }

function headingChildCountSuffix(row: Row): string {
  if (!showChildCount || !row.sectionStart) return '';
  const n = row.section.children.length;
  return n > 0 ? ` [${n}]` : '';
}

/** A collapsed section renders only its header; mark it when content hides below. */
function isCollapsedIndicator(row: Row): boolean {
  if (!row.sectionStart) return false;
  const s = row.section;
  if (!s.hidden) return false;
  return s.lines.length > 0 || s.children.length > 0 || s.header === '';
}
