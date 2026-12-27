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

type Anchor = { path: string; prefixes: string[]; offset: number };

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function sectionToken(section: Section): string {
  if (section.identity) return section.identity;
  const value = recordValue(section.value);
  const change = recordValue(value?.change);
  const hunk = recordValue(value?.hunk);
  const ref = recordValue(value?.ref);
  const token = section.type === 'process' && typeof value?.id === 'number' ? String(value.id)
    : section.type === 'hunk' && typeof hunk?.diffHeader === 'string'
      ? `${value?.file ?? hunk.file ?? ''}:${hunk.diffHeader}`
      : typeof change?.file === 'string' ? `${value?.kind ?? section.type}:${change.file}`
        : typeof value?.hash === 'string' ? value.hash
          : typeof ref?.name === 'string' ? ref.name
            : typeof value?.path === 'string' ? value.path
              : typeof value?.index === 'number' ? String(value.index)
                : typeof section.value === 'string' ? section.value
                  : section.header;
  return `${section.type}:${token}`;
}

function sectionPathKey(section: Section): string {
  const chain: Section[] = [];
  for (let current: Section | undefined = section; current; current = current.parent) chain.push(current);
  return chain.reverse().map((item, index) => {
    const siblings = item.parent?.children ?? [item];
    const token = sectionToken(item);
    const occurrence = siblings.slice(0, siblings.indexOf(item)).filter(s => sectionToken(s) === token).length;
    return `${token}#${occurrence}`;
  }).join('/');
}

function rowAnchor(rows: Row[], index: number): Anchor | undefined {
  const row = rows[index];
  if (!row) return undefined;
  const pathKeys: string[] = [];
  for (const section of row.path) pathKeys.push(sectionPathKey(section));
  const path = pathKeys.join('/');
  const offset = rows.slice(0, index).filter(candidate => candidate.section === row.section).length;
  return { path, prefixes: pathKeys, offset };
}

function findAnchor(rows: Row[], anchor: Anchor | undefined, allowParentFallback: boolean): number | undefined {
  if (!anchor) return undefined;
  const exact = rows.findIndex((row, index) => rowPathKey(row) === anchor.path
    && rows.slice(0, index).filter(candidate => candidate.section === row.section).length === anchor.offset);
  if (exact >= 0) return exact;
  if (!allowParentFallback) return undefined;
  for (let i = anchor.prefixes.length - 1; i >= 0; i--) {
    const prefix = anchor.prefixes.slice(0, i + 1).join('/');
    const fallback = rows.findIndex(row => rowPathKey(row) === prefix && row.sectionStart);
    if (fallback >= 0) return fallback;
  }
  return undefined;
}

function rowPathKey(row: Row): string {
  return row.path.map(sectionPathKey).join('/');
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
    const oldCursor = rowAnchor(this.rows, this.cursor);
    const oldMark = this.mark === undefined ? undefined : rowAnchor(this.rows, this.mark);
    const oldScroll = rowAnchor(this.rows, this.scroll);
    this.root = root;
    this.applyVisibilityByPath(root, oldVisibility);
    this.rows = flatten(root);
    this.reconcileAnchors(oldCursor, oldMark, oldScroll);
  }

  /** Preserve user-collapsed sections across a refresh by structural path. */
  private visibilityByPath(root: Section): Map<string, boolean> {
    const out = new Map<string, boolean>();
    const walk = (section: Section) => {
      out.set(sectionPathKey(section), section.hidden);
      section.children.forEach(child => walk(child));
    };
    walk(root);
    return out;
  }

  private applyVisibilityByPath(root: Section, old: Map<string, boolean>): void {
    const walk = (section: Section) => {
      const previous = old.get(sectionPathKey(section));
      if (previous !== undefined) section.hidden = previous;
      section.children.forEach(child => walk(child));
    };
    walk(root);
  }

  refreshRows(): void {
    const oldCursor = rowAnchor(this.rows, this.cursor);
    const oldMark = this.mark === undefined ? undefined : rowAnchor(this.rows, this.mark);
    const oldScroll = rowAnchor(this.rows, this.scroll);
    this.rows = flatten(this.root);
    this.reconcileAnchors(oldCursor, oldMark, oldScroll);
  }

  private reconcileAnchors(cursor: Anchor | undefined, mark: Anchor | undefined, scroll: Anchor | undefined): void {
    this.cursor = findAnchor(this.rows, cursor, true) ?? Math.min(this.cursor, Math.max(0, this.rows.length - 1));
    this.mark = findAnchor(this.rows, mark, false);
    this.scroll = findAnchor(this.rows, scroll, true) ?? Math.min(this.scroll, Math.max(0, this.rows.length - 1));
    this.clampCursor();
    if (this.scroll < 0) this.scroll = 0;
    if (this.rows.length === 0) this.mark = undefined;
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
    const startRow = this.rows[range.from];
    const endRow = this.rows[range.to];
    if (!startRow || !endRow) return { error: 'Region is outside the visible buffer' };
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
    if (i0 < 0 || i1 < 0) return { error: 'Region sections are no longer present' };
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
