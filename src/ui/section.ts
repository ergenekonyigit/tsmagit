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

export class Section {
  children: Section[] = [];
  lines: SectionLine[] = [];
  hidden = false;
  parent?: Section;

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
}

export function flatten(root: Section): Row[] {
  const rows: Row[] = [];
  const walk = (s: Section, path: Section[]) => {
    if (s.hidden && !s.isRoot) {
      // hidden sections still show their header as one collapsible row
      const p = [...path, s];
      if (s.header !== '') rows.push({ text: s.header, style: 'header', section: s, path: p });
      return;
    }
    const p2 = [...path, s];
    if (s.header !== '') rows.push({ text: s.header, style: 'header', section: s, path: p2 });
    for (const l of s.lines) rows.push({ text: l.text, style: l.style, value: l.value, action: l.action, section: s, path: p2 });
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
