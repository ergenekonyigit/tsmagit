// Port of magit-section.el: hierarchical sections with hidden state, value
// bindings, and line-based rendering. This is the core interaction model.

export interface SectionLine {
  text: string;
  style?: string; // style key for faces
  /** Optional semantic payload bound to this line (commit, file, hunk...) */
  value?: unknown;
  /** Action id used by RET (visit thing at point) */
  action?: string;
}

/** Handler invoked for a key pressed while point is inside a section of the
 * mapped type. Port of magit's per-type `magit-TYPE-section-map` keymaps. */
export type SectionKeyHandler = (ctx: { section: Section; row: Row }) => void | Promise<void>;

/** Registry: section type -> key -> handler (magit-<type>-section-map). */
export class SectionKeymapRegistry {
  private maps = new Map<string, Record<string, SectionKeyHandler>>();

  define(type: string, keys: Record<string, SectionKeyHandler>): void {
    this.maps.set(type, { ...(this.maps.get(type) ?? {}), ...keys });
  }

  lookup(type: string | undefined, key: string): SectionKeyHandler | undefined {
    return type ? this.maps.get(type)?.[key] : undefined;
  }
}

const SECTION_KEYMAPS = new SectionKeymapRegistry();

export function defineSectionKeymap(type: string, keys: Record<string, SectionKeyHandler>): void {
  SECTION_KEYMAPS.define(type, keys);
}

export function lookupSectionKey(type: string | undefined, key: string): SectionKeyHandler | undefined {
  if (!type) return undefined;
  return SECTION_KEYMAPS.lookup(type, key);
}

export class Section {
  children: Section[] = [];
  lines: SectionLine[] = [];
  hidden = false;
  parent?: Section;
  /** Inserting hook/command name for `H` introspection. */
  hookName?: string;
  /** Semantic face for the section heading (defaults to `header`). */
  headerStyle?: string;
  /** Stable semantic identity used when the section tree is rebuilt. */
  identity?: string;

  constructor(
    public type: string,
    public header = '',
    public value: unknown = undefined,
  ) {}

  addSection(s: Section): Section {
    s.parent = this;
    this.children.push(s);
    return s;
  }

  addLine(text: string, opts: Partial<SectionLine> = {}): Section {
    this.lines.push({ text, ...opts });
    return this;
  }

  get isRoot(): boolean { return this.parent === undefined; }

  root(): Section {
    let s: Section = this;
    while (!s.isRoot) s = s.parent!;
    return s;
  }

  /** Depth in the tree (root is depth -1 conceptually; its children are 0). */
  get depth(): number {
    let d = -1;
    let s: Section | undefined = this;
    while (s) { d++; s = s.parent; }
    return Math.max(0, d - 1);
  }
}

/** Flattened view of visible sections into renderable rows. */
export interface Row {
  text: string;
  style?: string;
  value?: unknown;
  action?: string;
  /** The deepest section owning this row */
  section: Section;
  /** Chain of sections from root to owner */
  path: Section[];
  /** True on the first row emitted for its owning section (movement anchor). */
  sectionStart?: boolean;
}

export function flatten(root: Section): Row[] {
  const rows: Row[] = [];
  const walk = (s: Section, path: Section[]) => {
    let first = true;
    const emit = (r: Omit<Row, 'sectionStart'> & { sectionStart?: boolean }) => {
      rows.push(first ? { ...r, sectionStart: true } : r);
      first = false;
    };
    if (s.hidden && !s.isRoot) {
      // hidden sections still show their header as one collapsible row
      const p = [...path, s];
      if (s.header !== '') emit({ text: s.header, style: s.headerStyle ?? 'header', section: s, path: p });
      return;
    }
    const p2 = [...path, s];
    if (s.header !== '') emit({ text: s.header, style: s.headerStyle ?? 'header', value: s.value, section: s, path: p2 });
    for (const l of s.lines) emit({ text: l.text, style: l.style, value: l.value, action: l.action, section: s, path: p2 });
    for (const c of s.children) walk(c, p2);
  };
  if (!root.isRoot) walk(root, []);
  else for (const c of root.children) walk(c, [root]);
  return rows;
}

/** Find nearest ancestor (inclusive) of a row's section whose type matches. */
export function enclosingSectionOfType(row: Row | undefined, types: string[]): Section | undefined {
  if (!row) return undefined;
  for (let i = row.path.length - 1; i >= 0; i--) {
    if (types.includes(row.path[i]!.type)) return row.path[i]!;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Section movement (port of magit-section.el movement commands)
// ---------------------------------------------------------------------------

function startRows(rows: Row[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) if (rows[i]!.sectionStart) out.push(i);
  return out;
}

/** `p` (magit-section-backward): snap to current section beginning; when
 * already there move to the previous visible section beginning. */
export function movePreviousSection(buffer: { cursor: number; rows: Row[] }): boolean {
  const starts = startRows(buffer.rows);
  if (starts.length === 0) return false;
  const cur = buffer.cursor;
  // deepest section owning the current row
  const own = buffer.rows[cur]?.section;
  const ownStart = starts.find(i => buffer.rows[i]!.section === own);
  if (ownStart !== undefined && cur > ownStart) {
    buffer.cursor = ownStart;
    return true;
  }
  const prev = [...starts].reverse().find(i => i < cur);
  if (prev === undefined) return false;
  buffer.cursor = prev;
  return true;
}

/** `n` (magit-section-forward): next visible section beginning. */
export function moveNextSection(buffer: { cursor: number; rows: Row[] }): boolean {
  const next = startRows(buffer.rows).find(i => i > buffer.cursor);
  if (next === undefined) return false;
  buffer.cursor = next;
  return true;
}

function siblingMove(buffer: { cursor: number; rows: Row[] }, forward: boolean): boolean {
  const row = buffer.rows[buffer.cursor];
  if (!row) return false;
  const sec = row.section;
  const parent = sec.parent;
  const siblings = parent ? parent.children : [sec];
  let idx = siblings.indexOf(sec);
  while (idx !== -1) {
    idx += forward ? 1 : -1;
    if (idx < 0 || idx >= siblings.length) break;
    const target = siblings[idx]!;
    const targetStart = buffer.rows.findIndex(r => r.section === target && r.sectionStart);
    if (targetStart >= 0) { buffer.cursor = targetStart; return true; }
  }
  // no sibling found: fall back to the parent
  return moveToParent(buffer);
}

export function moveToParent(buffer: { cursor: number; rows: Row[] }): boolean {
  const row = buffer.rows[buffer.cursor];
  const parent = row?.section.parent;
  if (!parent || parent.isRoot) return false;
  const pStart = buffer.rows.findIndex(r => r.section === parent && r.sectionStart);
  if (pStart >= 0) { buffer.cursor = pStart; return true; }
  return false;
}

export function movePreviousSibling(buffer: { cursor: number; rows: Row[] }): boolean {
  return siblingMove(buffer, false);
}
export function moveNextSibling(buffer: { cursor: number; rows: Row[] }): boolean {
  return siblingMove(buffer, true);
}

// ---------------------------------------------------------------------------
// Section visibility (port of magit-section cycle/show-level commands)
// ---------------------------------------------------------------------------

function descendants(s: Section): Section[] {
  const out: Section[] = [];
  const walk = (x: Section) => { for (const c of x.children) { out.push(c); walk(c); } };
  walk(s);
  return out;
}

/** Depth counted from top level (top-level sections are level 1). */
export function sectionLevel(s: Section): number {
  let d = 0;
  let x: Section | undefined = s;
  while (x && !x.isRoot) { d++; x = x.parent; }
  return d;
}

/** `C-c TAB` / `C-<tab>` (magit-section-cycle): collapsed -> headings -> all. */
export function cycleSectionVisibility(section: Section): void {
  const kids = section.children;
  const state = visibilityState(section);
  if (state === 'collapsed') {
    // show children headings only
    for (const k of kids) {
      k.hidden = false;
      for (const d of descendants(k)) d.hidden = true;
    }
  } else if (state === 'headings') {
    for (const d of descendants(section)) d.hidden = false;
  } else {
    for (const k of kids) k.hidden = true;
  }
}

function visibilityState(section: Section): 'collapsed' | 'headings' | 'expanded' {
  const kids = section.children;
  if (kids.length === 0 || kids.every(k => k.hidden)) return 'collapsed';
  const deeperVisible = kids.some(k => descendants(k).some(d => !d.hidden));
  return deeperVisible ? 'expanded' : 'headings';
}

/** `M-<tab>`-style cycle over diff-related sections in the whole buffer. */
const DIFF_TYPES = new Set(['unstaged', 'staged', 'untracked', 'unmerged', 'file', 'hunk-group', 'hunk', 'diff', 'diffstaged']);

export function cycleDiffVisibility(root: Section): 'collapsed' | 'headings' | 'expanded' {
  const nodes: Section[] = [];
  const walk = (s: Section) => { for (const c of s.children) { if (DIFF_TYPES.has(c.type)) nodes.push(c); walk(c); } };
  walk(root);
  if (nodes.length === 0) return 'collapsed';
  const allCollapsed = nodes.every(n => n.children.length === 0 || n.children.every(k => k.hidden));
  const anyExpanded = nodes.some(n => descendants(n).some(d => !d.hidden));
  const apply = (fn: (n: Section) => void) => { for (const n of nodes) fn(n); };
  if (allCollapsed) {
    apply(n => { n.hidden = false; for (const d of descendants(n)) d.hidden = true; });
    return 'headings';
  } else if (!anyExpanded) {
    apply(n => { n.hidden = false; for (const d of descendants(n)) d.hidden = false; });
    return 'expanded';
  } else {
    apply(n => { n.hidden = false; for (const k of n.children) k.hidden = true; });
    return 'collapsed';
  }
}

/** `S-TAB` (magit-section-cycle-global): level 1 -> 2 -> all -> 1. */
export function cycleGlobalVisibility(root: Section): number {
  const levels = descendants(root).map(sectionLevel);
  const maxLevel = Math.max(1, ...levels, root.children.length ? 1 : 0);
  const shown = (level: number): boolean => descendants(root).every(d => d.hidden || sectionLevel(d) <= level);
  const phase = shown(maxLevel) ? 'all' : shown(1) ? 'one' : 'mid';
  const target = phase === 'all' ? 1 : phase === 'one' ? Math.min(2, maxLevel) : maxLevel;
  showLevelAll(root, target);
  return target;
}

/** `M-1..M-4`: show entire buffer up to level N. */
export function showLevelAll(root: Section, level: number): void {
  const walk = (s: Section) => {
    for (const c of s.children) {
      c.hidden = sectionLevel(c) > level;
      if (!c.hidden) walk(c);
    }
  };
  walk(root);
}

/** `1..4` (magit-section-show-level-N): show sections surrounding point up to level N. */
export function showLevelAround(row: Row | undefined, level: number): void {
  if (!row) return;
  // ancestors always visible
  for (const a of row.path) if (!a.isRoot) a.hidden = false;
  const top = row.path[1] ?? row.section; // top-level section containing point
  const walk = (s: Section) => {
    for (const c of s.children) {
      c.hidden = sectionLevel(c) > level;
      if (!c.hidden) walk(c);
    }
  };
  walk(top);
}

/** Initial per-type visibility rules consulted by buffer builders. */
const INITIAL_HIDDEN = new Set<string>([]);

export function initialVisibilityFor(type: string): 'show' | 'hide' {
  return INITIAL_HIDDEN.has(type) ? 'hide' : 'show';
}

// ---------------------------------------------------------------------------
// describe-section-briefly (dev aid kept per terminal-mappings.md)
// ---------------------------------------------------------------------------

export function describeSectionBriefly(row: Row | undefined): string {
  if (!row) return 'No section at point';
  const lineage = row.path.filter(s => !s.isRoot).map(s => s.type).join('/');
  const value = row.section.value === undefined ? '' : ` value:${JSON.stringify(row.section.value)?.slice(0, 60)}`;
  return `${lineage || '(root)'}${value}`;
}
