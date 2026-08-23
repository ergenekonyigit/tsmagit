import * as readline from 'readline';

export interface IO {
  setStatus(msg: string): void;
  clearStatus(): void;
  readKey(): Promise<string>;
  prompt(text: string): Promise<string>;
  confirm(text: string): Promise<boolean>;
  selectAction(promptText: string, options: Array<{ key: string; description: string }>): Promise<string | undefined>;
}

export class TerminalIO implements IO {
  private statusMsg = '';
  private rl: readline.Interface;

  constructor(
    private render: () => void,
    private onQuitKey?: () => void
  ) {
    this.rl = readline.createInterface({ input: process.stdin, terminal: false });
  }

  close(): void { this.rl.close(); }

  private rawMode(on: boolean): void {
    if (process.stdin.isTTY) process.stdin.setRawMode(on);
  }

  setStatus(msg: string): void { this.statusMsg = msg; this.render(); }
  clearStatus(): void { this.statusMsg = ''; this.render(); }

  /** Read a single keypress from stdin in raw mode. */
  readKey(): Promise<string> {
    return new Promise(resolve => {
      const wasRaw = process.stdin.isTTY ? process.stdin.isRaw : false;
      this.rawMode(true);
      const handler = (data: Buffer) => {
        process.stdin.removeListener('data', handler);
        this.rawMode(wasRaw);
        const s = data.toString();
        if ((s === 'q' || s === 'Q') && this.onQuitKey && this.quitArmed()) {
          this.onQuitKey();
          resolve('q');
          return;
        }
        resolve(s === '\r' || s === '\n' ? 'RET' : s);
      };
      process.stdin.once('data', handler);
    });
  }

  private quitPending = false;
  private quitArmed(): boolean { return !!this.onQuitKey; }

  armQuit(): void { this.quitPending = true; }

  async prompt(text: string): Promise<string> {
    // raw-mode line editor: avoids readline/rawmode races with the TUI loop.
    // Renders the prompt + current buffer in the status line; RET submits,
    // C-u clears the line, DEL/BS erases a char, C-c/ESC aborts (empty).
    let buf = '';
    const drawPrompt = () => this.setStatus(`${text}: ${buf}_`);
    drawPrompt();
    while (true) {
      const key = await this.readKey();
      if (key === 'RET') break;
      if (key === '\x03' || key === '\x07') { buf = ''; break; }
      if (key === '\x15') { buf = ''; drawPrompt(); continue; } // C-u
      if (key === '\x7f' || key === '\x08') { buf = buf.slice(0, -1); drawPrompt(); continue; }
      if (key.length === 1 && key >= ' ') { buf += key; drawPrompt(); continue; }
      // ignore other control sequences
    }
    this.clearStatus();
    return buf.trim();
  }

  async confirm(text: string): Promise<boolean> {
    this.setStatus(`${text} (y or n)`);
    const key = await this.readKey();
    this.clearStatus();
    return key.toLowerCase().startsWith('y');
  }

  async selectAction(promptText: string, options: Array<{ key: string; description: string }>): Promise<string | undefined> {
    const optionsStr = options.map(o => o.description).join(', ');
    this.setStatus(`${promptText}: Select one of ${optionsStr} or [q] to abort`);
    while (true) {
      const key = (await this.readKey()).toLowerCase();
      this.clearStatus();
      if (key === 'q' || key === '\x1b' || key === '\x03') return undefined;
      const found = options.find(o => o.key === key);
      return found?.key;
    }
  }
}
