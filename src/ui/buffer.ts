// Section-based buffer rendering, port of magit-section / edamagit views/general/*
import * as fs from 'fs';
import * as path from 'path';

export interface Highlight { line: number; start: number; end: number; kind: 'path' | 'hash' | 'branch' | 'hunk' }

export class MagitSection {
  children: MagitSection[] = [];
  lines: string[] = [];
  highlights: Highlight[] = [];
  constructor(public header: string, public type: string = 'section') { }

  addLine(line: string): this {
    this.lines.push(line);
    return this;
  }
  addSection(s: MagitSection): this { this.children.push(s); return this; }
}

export interface RenderedLine {
  text: string;
  sectionPath: MagitSection[];
  highlights: Highlight[];
  action?: string; // action id bound to this line
  data?: any;
}

export class MagitBuffer {
  sections: MagitSection[] = [];
  rendered: RenderedLine[] = [];
  cursor = 0; // index into rendered
  scroll = 0;
  repoRoot = '';

  setSections(sections: MagitSection[]) { this.sections = sections; }

  render(): void {
    this.rendered = [];
    const walk = (s: MagitSection, path_: MagitSection[]) => {
      const fullPath = [...path_, s];
      if (s.header) {
        this.rendered.push({ text: s.header, sectionPath: fullPath, highlights: [] });
      }
      s.lines.forEach(l => this.rendered.push({ text: l, sectionPath: fullPath, highlights: s.highlights }));
      s.children.forEach(c => walk(c, fullPath));
    };
    this.sections.forEach(s => walk(s, []));
  }

  get height(): number { return this.rendered.length; }
  currentLine(): RenderedLine | undefined { return this.rendered[this.cursor]; }
}

// --- terminal rendering ---

export const COLORS = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  blue: '\x1b[34m', magenta: '\x1b[35m', cyan: '\x1b[36m',
  gray: '\x1b[90m', inverse: '\x1b[7m'
};

export function colorizeLine(text: string, cursorOnLine: boolean): string {
  let out = text
    // diff lines
    .replace(/^(\+{1,2})(?!\+)/, `${COLORS.green}$1`)
    .replace(/^(-{1,2})(?!\-)/, `${COLORS.red}$1`)
    .replace(/^(@@[^@]*@@)/, `${COLORS.cyan}$1`)
    // headers
    .replace(/^(Untracked files|Unstaged changes|Staged changes|Unmerged into|Stashes|Recent commits|Unpushed|Unpulled|Rebasing|Merging|Cherry-picking|Reverting|Bisecting|Submodules)/, `${COLORS.bold}$1`)
    .replace(/^(Head|Tag): /, `${COLORS.bold}${COLORS.magenta}$1: `)
    // hashes
    .replace(/\b([0-9a-f]{7,40})\b/g, `${COLORS.yellow}$1${COLORS.reset}`)
    // refs like origin/main
    .replace(/(\b(?:[a-zA-Z0-9_\-]+\/)*[a-zA-Z0-9_\-\.]+)\s*\$/g, '$1');
  if (cursorOnLine) out = `${COLORS.inverse}${out}${COLORS.reset}`;
  return out + COLORS.reset;
}

export function renderFrame(buffer: MagitBuffer, statusMessage: string, rows: number): string {
  const visible = buffer.rendered.slice(buffer.scroll, buffer.scroll + rows - 1);
  const lines = visible.map((l, i) => colorizeLine(l.text, buffer.scroll + i === buffer.cursor));
  if (statusMessage) lines.push(COLORS.dim + statusMessage + COLORS.reset);
  else lines.push('');
  return lines.join('\n') + '\n';
}
