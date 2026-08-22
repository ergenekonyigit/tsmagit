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
    // restore cooked mode and use readline
    this.rawMode(false);
    const temp = readline.createInterface({ input: process.stdin, output: process.stderr, prompt: '' });
    const answer: string = await new Promise(res => temp.question(`${text}: `, res));
    temp.close();
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    this.render();
    return answer.trim();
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
