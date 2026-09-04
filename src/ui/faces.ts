// Face definitions: semantic names -> Style (port of magit faces).
import { Style } from '../ui/screen';

export const FACES: Record<string, Style> = {
  'header': { attrs: ['bold'], fg: 'bright-white' },
  'section-heading': { attrs: ['bold'], fg: 'cyan' },
  'branch': { fg: 'bright-green', attrs: ['bold'] },
  'local-branch': { fg: 'blue' },
  'remote-branch': { fg: 'green' },
  'tag': { fg: 'yellow' },
  'current-branch': { fg: 'bright-blue', attrs: ['bold'] },
  'region': { bg: 'blue' },
  'hunk-heading': { fg: 'cyan', attrs: ['bold'] },
  'diff-whitespace': { fg: 'bright-red', attrs: ['underline'] },
  'diff-indent': { fg: 'bright-black' },
  'diff-indicator-add': { fg: 'green', attrs: ['bold'] },
  'diff-indicator-del': { fg: 'red', attrs: ['bold'] },
  'hash': { fg: 'yellow' },
  'diff-add': { fg: 'green' },
  'diff-del': { fg: 'red' },
  'diff-hunk': { fg: 'cyan' },
  'dim': { fg: 'bright-black' },
  'error': { fg: 'bright-red', attrs: ['bold'] },
  'success': { fg: 'green', attrs: ['bold'] },
  'menu-key': { fg: 'bright-cyan', attrs: ['bold'] },
  'cursor': { attrs: ['inverse'] },
  'status': { fg: 'bright-black' },
  'process-ok': { fg: 'green' },
  'process-ng': { fg: 'red', attrs: ['bold'] },
  // magit-sequence faces (in-progress rebase info color coding)
  'seq-stop': { fg: 'green' },
  'seq-part': { fg: 'yellow' },
  'seq-head': { fg: 'bright-blue' },
  'seq-drop': { fg: 'red' },
};

export function face(name?: string): string | undefined {
  return name;
}

/** Resolve face name list to a Style. First match wins per attribute. */
export function resolveFace(...names: (string | undefined)[]): Style {
  for (const n of names) {
    if (n && FACES[n]) return FACES[n]!;
  }
  return {};
}
