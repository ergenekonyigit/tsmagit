// Confirmation framework porting magit's magit-confirm family ([MAP:confirm]).
// Wordings adopted verbatim from 4.7.0 lisp (prompt-wordings.md inventory):
// trailing `? `, item-list + blank line + plural form, symbol-generated
// prompts, two-tier y/n vs typed yes/no.

export interface ConfirmConfig {
  /** Action symbols that skip confirmation (magit-no-confirm). */
  noConfirm: Set<string>;
  /** Action symbols escalated to typed yes/no (magit-slow-confirm). */
  slowConfirm: Set<string>;
}

/** The UI surface TuiApp provides (y/n overlay vs typed yes/no overlay). */
export interface ConfirmUi {
  confirm(prompt: string): Promise<boolean>;
  typedConfirm(prompt: string): Promise<boolean>;
  setStatus(msg: string): void;
}

export const DEFAULT_NO_CONFIRM = new Set(['set-and-push']);
export const DEFAULT_SLOW_CONFIRM = new Set(['drop-stashes']);

export function defaultConfirmConfig(): ConfirmConfig {
  return { noConfirm: new Set(DEFAULT_NO_CONFIRM), slowConfirm: new Set(DEFAULT_SLOW_CONFIRM) };
}

/** Parse `a,b,c` style git-config values into the registry. */
export function applyConfirmConfigLists(cfg: ConfirmConfig, noConfirmList?: string, slowConfirmList?: string): void {
  if (noConfirmList !== undefined) {
    cfg.noConfirm = new Set(noConfirmList.split(',').map(s => s.trim()).filter(Boolean));
  }
  if (slowConfirmList !== undefined) {
    cfg.slowConfirm = new Set(slowConfirmList.split(',').map(s => s.trim()).filter(Boolean));
  }
}

/** Generated wording: action symbol capitalized, hyphens -> spaces. */
export function generatedWording(action: string): string {
  return action.charAt(0).toUpperCase() + action.slice(1).replace(/-/g, ' ');
}

export interface ConfirmRequest {
  /** Action symbol for gating (omit for unsuppressible raw confirms). */
  action?: string;
  /** Explicit wording without the trailing `? `. */
  prompt?: string;
  /** Plural form with a `%d` placeholder (e.g. `Discard %d hunks from %s`). */
  pluralPrompt?: string;
  /** Multi-item selection: items listed, blank line, plural question. */
  items?: string[];
  /** confirm-files wrapper: `<Verb> "<file>"? ` / `<Verb> %d files? `. */
  files?: string[];
  noun?: string;
}

function renderPrompt(req: ConfirmRequest): string {
  const base = req.prompt ?? (req.action ? generatedWording(req.action) : 'Confirm');
  if (req.files && req.files.length === 1) return `${base} "${req.files[0]}"? `;
  if (req.files && req.files.length > 1) return `${base} ${req.files.length} files? `;
  if (req.items && req.items.length > 1 && req.pluralPrompt) {
    const count = req.items.length;
    const plural = req.pluralPrompt.replace('%d', String(count));
    return `${req.items.join('\n')}\n\n${plural}? `;
  }
  return `${base}? `;
}

/** The gate. Declining aborts the whole batch (returns false). */
export async function confirmAction(ui: ConfirmUi, cfg: ConfirmConfig, req: ConfirmRequest): Promise<boolean> {
  if (req.action && (cfg.noConfirm.has(req.action) || cfg.noConfirm.has('*'))) return true;
  const prompt = renderPrompt(req);
  const slow = req.action !== undefined && cfg.slowConfirm.has(req.action);
  const ok = slow ? await ui.typedConfirm(prompt) : await ui.confirm(prompt);
  if (!ok) ui.setStatus('Abort');
  return ok;
}
