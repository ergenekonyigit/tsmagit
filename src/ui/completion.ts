// Built-in completing-read ([MAP:completion]): pick list with substring
// typeahead, default candidate preselected on top, RET confirms it,
// Esc/C-g aborts. Multi-select is never a prompt feature.
import { MagitBuffer } from './bufferModel';

export interface CompletingReadOpts {
  collection: string[];
  prompt: string;
  /** Candidates failing the predicate are hidden (magit-completing-read). */
  predicate?: (item: string) => boolean;
  /** Non-nil input must match a candidate. Default true (require-match). */
  requireMatch?: boolean;
  /** Candidate preselected on top; RET with no edit confirms it. */
  fallbackDefault?: string;
}

export interface CompletionState {
  query: string;
  filtered: string[];
  selected: number;
  done?: { value?: string };
}

export function initCompletion(opts: CompletingReadOpts): CompletionState {
  const collection = opts.collection.filter(c => !opts.predicate || opts.predicate(c));
  const unique = [...new Set(collection)];
  const filtered = orderWithDefault(unique, opts.fallbackDefault);
  return { query: '', filtered, selected: 0 };
}

function orderWithDefault(items: string[], def?: string): string[] {
  if (!def) return items;
  const rest = items.filter(i => i !== def);
  return items.includes(def) ? [def, ...rest] : items;
}

export function filterCompletion(state: CompletionState, opts: CompletingReadOpts): void {
  const base = opts.collection.filter(c => !opts.predicate || opts.predicate(c));
  const q = state.query.toLowerCase();
  const matches = q ? base.filter(c => c.toLowerCase().includes(q)) : base;
  state.filtered = orderWithDefault([...new Set(matches)], opts.fallbackDefault);
  if (state.selected >= state.filtered.length) state.selected = Math.max(0, state.filtered.length - 1);
}

/** Handle one key; returns 'done' | 'abort' | 'continue'. */
export function completionKey(state: CompletionState, opts: CompletingReadOpts, key: string): 'done' | 'abort' | 'continue' {
  switch (key) {
    case 'RET': {
      const chosen = state.filtered[state.selected];
      if (chosen === undefined) {
        if (opts.requireMatch !== false) return 'continue';
        state.done = { value: state.query };
        return 'done';
      }
      state.done = { value: chosen };
      return 'done';
    }
    case 'ESC':
    case 'C-g':
      return 'abort';
    case '<down>':
    case 'C-n':
      state.selected = Math.min(state.filtered.length - 1, state.selected + 1);
      return 'continue';
    case '<up>':
    case 'C-p':
      state.selected = Math.max(0, state.selected - 1);
      return 'continue';
    case 'DEL':
      state.query = state.query.slice(0, -1);
      filterCompletion(state, opts);
      return 'continue';
    default:
      if (key.length === 1 && key !== ' ') {
        state.query += key;
        filterCompletion(state, opts);
        return 'continue';
      }
      if (key === ' ') { state.query += ' '; filterCompletion(state, opts); return 'continue'; }
      return 'continue';
  }
}

/** Overlay lines for the prompt box. */
export function renderCompletion(state: CompletionState, opts: CompletingReadOpts, maxItems = 12): string[] {
  const lines = [`${opts.prompt} ${state.query.length ? state.query : ''}`];
  const visible = state.filtered.slice(0, maxItems);
  if (visible.length === 0) lines.push('  (no match)');
  for (let i = 0; i < visible.length; i++) {
    lines.push(`${i === state.selected ? '>' : ' '} ${visible[i]}`);
  }
  if (state.filtered.length > maxItems) lines.push(`  ... ${state.filtered.length - maxItems} more`);
  return lines;
}

/** Render helper for tests / headless use against a buffer surface. */
export function completionOverlayBuffer(name: string, state: CompletionState, opts: CompletingReadOpts): MagitBuffer {
  const b = new MagitBuffer({ name: 'completion', title: 'Completion' }, name);
  const root = b.root;
  for (const l of renderCompletion(state, opts)) root.addLine(l, { style: l.startsWith('>') ? 'menu-key' : undefined });
  b.setRoot(root);
  return b;
}
