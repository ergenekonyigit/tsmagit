// OSC52 clipboard copy ([MAP:clipboard]): C-w/M-w target the system
// clipboard through the OSC 52 escape sequence. Default on; the
// `tsmagit.clipboard-osc52` config toggle disables it. Inside tmux the
// sequence is wrapped in the passthrough form so it reaches the outer
// terminal (tmux needs `set -g allow-passthrough on`).
import { GitContext } from '../commands/context';

const OSC = '\x1b]52;c;';
const ST = '\x07';
const DCS_TMUX_START = '\x1bPtmux;';
const DCS_TMUX_END = '\x1b\\';

export function enabled(ctx: GitContext): boolean {
  const v = ctx.config('tsmagit.clipboard-osc52');
  return v === undefined || v === 't' || v === 'true' || v === '1';
}

/** Build the raw escape sequence for TEXT (tmux-wrapped when $TMUX is set). */
export function osc52(text: string, tmux = !!process.env.TMUX): string {
  const payload = Buffer.from(text, 'utf8').toString('base64');
  const seq = `${OSC}${payload}${ST}`;
  if (!tmux) return seq;
  // passthrough wraps the sequence, doubling every ESC inside it
  return DCS_TMUX_START + seq.replace(/\x1b/g, '\x1b\x1b') + DCS_TMUX_END;
}

/**
 * Copy TEXT to the system clipboard; returns false when disabled by config.
 * Writing goes straight to stdout — safe mid-render because the sequence is
 * consumed by the terminal, never displayed.
 */
export function writeClipboard(ctx: GitContext, text: string): boolean {
  if (!enabled(ctx)) return false;
  process.stdout.write(osc52(text));
  return true;
}
