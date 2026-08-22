// Cell-based double-buffered terminal screen. Zero-dependency ANSI TUI core.

export type Color =
  | 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white'
  | 'bright-black' | 'bright-red' | 'bright-green' | 'bright-yellow'
  | 'bright-blue' | 'bright-magenta' | 'bright-cyan' | 'bright-white';

export interface Style {
  fg?: Color;
  bg?: Color;
  attrs?: Array<'bold' | 'dim' | 'italic' | 'underline' | 'inverse'>;
}

const FG: Record<Color, string> = {
  black: '30', red: '31', green: '32', yellow: '33', blue: '34', magenta: '35', cyan: '36', white: '37',
  'bright-black': '90', 'bright-red': '91', 'bright-green': '92', 'bright-yellow': '93',
  'bright-blue': '94', 'bright-magenta': '95', 'bright-cyan': '96', 'bright-white': '97',
};
const BG: Record<Color, string> = {
  black: '40', red: '41', green: '42', yellow: '43', blue: '44', magenta: '45', cyan: '46', white: '47',
  'bright-black': '100', 'bright-red': '101', 'bright-green': '102', 'bright-yellow': '103',
  'bright-blue': '104', 'bright-magenta': '105', 'bright-cyan': '106', 'bright-white': '107',
};
const ATTR: Record<string, string> = { bold: '1', dim: '2', italic: '3', underline: '4', inverse: '7' };

/** Precompiled style string for a face (magit-face). */
export function styleFor(s: Style): string {
  const parts: string[] = [];
  if (s.fg) parts.push(FG[s.fg]);
  if (s.bg) parts.push(BG[s.bg]);
  for (const a of s.attrs ?? []) parts.push(ATTR[a]);
  return parts.length ? `\x1b[${parts.join(';')}m` : '';
}

// wcwidth-lite: 0 for combining, 2 for wide east-asian, 1 otherwise
function charWidth(code: number): number {
  if (code === 0) return 0;
  if ((code >= 0x0300 && code <= 0x036f) || (code >= 0x200b && code <= 0x200f)) return 0;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    code === 0x2329 || code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) return 2;
  return 1;
}

export function lineWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += charWidth(ch.codePointAt(0)!);
  return w;
}

interface Cell { ch: string; style: string; width: number }

const RESET = '\x1b[0m';

export class Screen {
  private front: Cell[][] = [];
  private back: Cell[][] = [];
  private paintedOnce = false;

  constructor(public cols: number, public rows: number) {
    this.alloc();
  }

  private alloc() {
    const blank = (): Cell => ({ ch: ' ', style: '', width: 1 });
    this.back = [];
    for (let r = 0; r < this.rows; r++) {
      const row: Cell[] = new Array(this.cols);
      for (let c = 0; c < this.cols; c++) row[c] = blank();
      this.back.push(row);
    }
  }

  resize(cols: number, rows: number): void {
    // preserve overlap
    const oldBack = this.back;
    const oldCols = this.cols, oldRows = this.rows;
    this.cols = cols; this.rows = rows;
    this.alloc();
    for (let r = 0; r < Math.min(oldRows, rows); r++) {
      for (let c = 0; c < Math.min(oldCols, cols); c++) {
        const oc = oldBack[r]?.[c];
        if (oc) this.back[r]![c] = oc;
      }
    }
    this.paintedOnce = false; // full repaint on resize
  }

  clear(): void {
    this.alloc();
  }

  /** Write text at row,col with a style (precompiled string or Style object). Clips to bounds. */
  writeLine(row: number, col: number, text: string, style: string | Style = ''): void {
    const st = typeof style === 'string' ? style : styleFor(style);
    if (row < 0 || row >= this.rows || col >= this.cols) return;
    let x = col;
    for (const ch of text) {
      const w = charWidth(ch.codePointAt(0)!);
      if (w === 0) continue;
      if (x + w > this.cols) break;
      if (x < 0) { x += w; continue; }
      this.back[row]![x] = { ch, style: st, width: w };
      if (w === 2 && x + 1 < this.cols) this.back[row]![x + 1] = { ch: '', style: st, width: 0 };
      x += w;
    }
  }

  cellText(row: number, col: number, count: number): string {
    let out = '';
    for (let i = 0; i < count; i++) {
      const cell = this.back[row]?.[col + i];
      if (cell) out += cell.ch || '';
    }
    return out.trimEnd();
  }

  styleAt(row: number, col: number): Style {
    const st = this.back[row]?.[col]?.style ?? '';
    const m: Style = {};
    const match = /\x1b\[(?:([0-9]+);)?([0-9]+)/.exec(st);
    void match;
    // parse back the compiled codes
    const codes: string[] = [];
    const re = /\x1b\[([0-9]+)m/g;
    let m2: RegExpExecArray | null;
    while ((m2 = re.exec(st)) !== null) codes.push(m2[1]!);
    for (const code of codes) {
      const fgC = Object.entries(FG).find(([, v]) => v === code);
      const bgC = Object.entries(BG).find(([, v]) => v === code);
      if (fgC) m.fg = fgC[0] as Color;
      else if (bgC) m.bg = bgC[0] as Color;
      else {
        const attrEntry = Object.entries(ATTR).find(([, v]) => v === code);
        if (attrEntry) (m.attrs ??= []).push(attrEntry[0] as any);
      }
    }
    return m;
  }

  /** Render diff between back and front. Returns bytes to write ('' if none). */
  flush(): string {
    const out: string[] = [];
    let curStyle = '';
    const RESET_CUR = () => { if (curStyle) { out.push(RESET); curStyle = ''; } };
    if (!this.paintedOnce) {
      out.push('\x1b[2J\x1b[H');
      this.paintedOnce = true;
    }
    let anyChange = false;
    for (let r = 0; r < this.rows; r++) {
      const backRow = this.back[r]!;
      const frontRow = this.front[r];
      // find diff bounds
      let lo = -1, hi = -1;
      for (let c = 0; c < this.cols; c++) {
        const f = frontRow?.[c];
        const b = backRow[c]!;
        if (!f || f.ch !== b.ch || f.style !== b.style) {
          if (lo === -1) lo = c;
          hi = c;
        }
      }
      if (lo === -1) continue;
      anyChange = true;
      // expand hi past wide-char left halves
      while (hi + 1 < this.cols && backRow[hi + 1]!.width === 0) hi++;
      out.push(`\x1b[${r + 1};${lo + 1}H`);
      for (let c = lo; c <= hi; c++) {
        const cell = backRow[c]!;
        if (cell.width === 0) continue; // right half of wide char
        if (cell.style !== curStyle) {
          if (curStyle) out.push(RESET);
          if (cell.style) out.push(cell.style);
          curStyle = cell.style;
        }
        out.push(cell.ch || ' ');
      }
    }
    RESET_CUR();
    if (!anyChange) return '';
    // swap buffers
    this.front = this.back;
    this.alloc();
    return out.join('');
  }

  /** Full-frame render used in tests / non-tty rendering. */
  renderPlain(): string {
    const lines: string[] = [];
    for (let r = 0; r < this.rows; r++) lines.push(this.cellText(r, 0, this.cols));
    return lines.join('\n').replace(/\n+$/, '');
  }
}
