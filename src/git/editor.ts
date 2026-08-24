// Editor handoff primitive ([MAP:editor]): editing touchpoints suspend the
// TUI and spawn an external editor on the same file git would use.
// Resolution chain (git's own): GIT_EDITOR > core.editor > VISUAL > EDITOR
// > vi. When no editor can be resolved or spawned: error + hint; no built-in
// fallback editor ships. Exit 0 = operation proceeds, any other exit cancels.
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export const EDITOR_HINT =
  'no usable editor; set GIT_EDITOR, core.editor, VISUAL or EDITOR';

export interface EditorEnv {
  GIT_EDITOR?: string;
  VISUAL?: string;
  EDITOR?: string;
}

/** Resolve the editor command per git's chain; returns `vi` as last resort. */
export function resolveEditorCommand(
  env: EditorEnv,
  configGet?: (key: string) => string | undefined,
): string {
  const chain: Array<string | undefined> = [
    env.GIT_EDITOR?.trim() || undefined,
    configGet?.('core.editor')?.trim() || undefined,
    env.VISUAL?.trim() || undefined,
    env.EDITOR?.trim() || undefined,
    'vi',
  ];
  return chain.find(Boolean) ?? 'vi';
}

/** True when the resolved editor's binary is launchable (PATH or abs path).
 * A dead chain entry counts as "not resolvable" -> callers report the hint
 * instead of shipping any built-in fallback ([MAP:editor]). */
export function editorBinaryExists(cmd: string): boolean {
  const bin = cmd.split(/\s+/)[0]!;
  if (bin.includes('/')) return fs.existsSync(bin);
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return dirs.some(d => fs.existsSync(path.join(d, bin)));
}

/**
 * Spawn the editor command on a file with inherited stdio (caller must have
 * suspended the TUI). Returns the process exit code, or -1 when the editor
 * binary could not be launched at all (ENOENT & co).
 */
export function runEditorOnFile(
  editorCmd: string,
  file: string,
  opts: { cwd: string; line?: number },
): number {
  // editors configured with arguments ("code -w") keep them
  const parts = editorCmd.split(/\s+/).filter(Boolean);
  const args = [...parts.slice(1), ...(opts.line && opts.line > 0 ? [`+${opts.line}`] : []), file];
  const r = spawnSync(parts[0]!, args, { stdio: 'inherit', cwd: opts.cwd });
  if (r.error) return -1;
  return r.status ?? -1;
}
