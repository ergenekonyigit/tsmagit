// Key decoding: raw terminal bytes -> key events. Port of magit's keymap model
// (emacs-style key ids like 'g', 'C-x', 'M-x', 'RET', '<tab>', '<prior>').

export type KeyEvent =
  | { type: 'char'; char: string; raw: string }
  | { type: 'ctrl'; key: string; raw: string }   // C-a .. C-z etc
  | { type: 'alt'; key: string; raw: string }    // M-x (ESC prefix)
  | { type: 'key'; key: string; raw: string };   // named: RET TAB ESC DEL SPC <up> ...

const CSI_KEYS: Record<string, string> = {
  A: '<up>', B: '<down>', C: '<right>', D: '<left>',
  H: '<home>', F: '<end>',
  1: '', 2: '<insert>', 3: '<delete>', 5: '<prior>', 6: '<next>',
  Z: 'S-TAB',
};

export function parseKeySequence(data: string): KeyEvent[] {
  const events: KeyEvent[] = [];
  let i = 0;
  while (i < data.length) {
    const c = data[i]!;
    if (c === '\x1b') {
      const nxt = data[i + 1];
      if (nxt === undefined) { events.push({ type: 'key', key: 'ESC', raw: '\x1b' }); i += 1; continue; }
      if (nxt === '[') {
        // CSI sequence
        let j = i + 2;
        while (j < data.length && !/[A-Za-z~]/.test(data[j]!)) j++;
        const final = data[j];
        const params = data.slice(i + 2, j);
        if (final !== undefined) {
          const mapped = CSI_KEYS[final];
          if (final === '~') {
            const k = CSI_KEYS[params] ?? params;
            events.push({ type: 'key', key: k, raw: data.slice(i, j + 1) });
          } else if (mapped !== undefined) {
            events.push({ type: 'key', key: mapped, raw: data.slice(i, j + 1) });
          } else if (/^1;\d$/.test(params) || /^<\d+;\d+/.test(params)) {
            // xterm modifyOtherKeys / mouse — ignore modifiers, map base
            const base = CSI_KEYS[final] ?? '';
            events.push({ type: 'key', key: base, raw: data.slice(i, j + 1) });
          } else {
            events.push({ type: 'key', key: `csi:${final}${params}`, raw: data.slice(i, j + 1) });
          }
          i = j + 1;
        } else {
          events.push({ type: 'key', key: 'ESC', raw: '\x1b' });
          i += 1;
        }
        continue;
      }
      if (nxt === 'O') {
        // SS3 sequences: \x1bOP..S (F1-F4)
        const final = data[i + 2];
        const ss3: Record<string, string> = { P: '<f1>', Q: '<f2>', R: '<f3>', S: '<f4>' };
        if (final !== undefined) {
          events.push({ type: 'key', key: ss3[final] ?? `ssi:${final}`, raw: data.slice(i, i + 3) });
          i += 3;
        } else {
          events.push({ type: 'key', key: 'ESC', raw: '\x1b' });
          i += 1;
        }
        continue;
      }
      // ESC followed by something => M-<key>
      if (nxt < ' ') {
        // M-modified control keys: ESC TAB -> M-TAB, ESC RET -> M-RET
        const named: Record<string, string> = { '\t': 'M-TAB', '\r': 'M-RET', '\n': 'M-RET', '\x7f': 'M-DEL' };
        events.push({ type: 'key', key: named[nxt] ?? 'ESC', raw: data.slice(i, i + 2) });
      } else {
        events.push({ type: 'alt', key: nxt.toLowerCase() === nxt ? nxt : nxt.toLowerCase(), raw: data.slice(i, i + 2) });
      }
      i += 2;
      continue;
    }
    if (c === '\r') { events.push({ type: 'key', key: 'RET', raw: c }); i += 1; continue; }
    if (c === '\n') { events.push({ type: 'key', key: 'RET', raw: c }); i += 1; continue; }
    if (c === '\t') { events.push({ type: 'key', key: 'TAB', raw: c }); i += 1; continue; }
    if (c === '\x7f' || c === '\b') { events.push({ type: 'key', key: 'DEL', raw: c }); i += 1; continue; }
    if (c === ' ') { events.push({ type: 'char', char: ' ', raw: c }); i += 1; continue; }
    if (c === '\x00') { events.push({ type: 'key', key: 'C-SPC', raw: c }); i += 1; continue; }
    if (c < ' ') {
      // control char: C-a (0x01) .. 
      const key = String.fromCharCode(c.charCodeAt(0) + 96);
      events.push({ type: 'ctrl', key, raw: c });
      i += 1;
      continue;
    }
    events.push({ type: 'char', char: c, raw: c });
    i += 1;
  }
  return events;
}

/** Stable id used for binding lookup, e.g. 'g', 'C-x', 'M-x', 'RET', '<up>'. */
export function keyId(ev: KeyEvent): string {
  switch (ev.type) {
    case 'char': return ev.char;
    case 'ctrl': return `C-${ev.key}`;
    case 'alt': return `M-${ev.key}`;
    case 'key': return ev.key === 'TAB' ? 'TAB' : ev.key;
  }
}
