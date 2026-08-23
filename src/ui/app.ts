// Main TUI loop — port of magit-mode / magit-status keymap and transient popups
import { internalMagitStatus } from '../git/status';
import { gitRun, GitError, findRepoRoot } from '../git/runner';
import { MagitRepository, MagitChange, ChangeStatus, RefType } from '../git/models';
import { MagitBuffer, renderFrame } from '../ui/buffer';
import { buildStatusBuffer, fileAtPoint, hashAtPoint } from '../views/statusView';
import { TerminalIO } from '../ui/io';
import { TransientMenu, MenuCommand, showPickMenu, showPickMenuWithFreeform } from '../ui/menu';
import * as Git from '../commands/gitCommands';
import * as Misc from '../commands/misc';
import { runCommit, extendCommit, rewordCommit } from '../commands/commit';

const CLEAR_SCREEN = '\x1b[2J\x1b[H';
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';

export class MagitApp {
  repo!: MagitRepository;
  buffer!: MagitBuffer;
  io: TerminalIO;
  running = true;
  statusMessage = '';
  lastGitError: string | undefined;
  lastRawKey: string | undefined;

  constructor(public repoRoot: string) {
    this.io = new TerminalIO(() => this.draw());
  }

  async start(): Promise<void> {
    await this.refresh();
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdout.write(HIDE_CURSOR);
    try {
      while (this.running) {
        this.draw();
        const key = await this.io.readKey();
        await this.handleKey(key);
      }
    } finally {
      process.stdout.write(SHOW_CURSOR + '\x1b[0m');
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
    }
  }

  async refresh(): Promise<void> {
    this.repo = await internalMagitStatus(this.repoRoot);
    this.buffer = buildStatusBuffer(this.repo);
    this.statusMessage = '';
  }

  async refreshQuiet(): Promise<void> {
    try {
      await this.refresh();
    } catch (e) {
      this.lastGitError = String(e);
    }
  }

  draw(): void {
    const rows = process.stdout.rows ?? 40;
    let frame = renderFrame(this.buffer, this.statusMessage, rows);
    process.stdout.write(CLEAR_SCREEN + frame);
  }

  setStatus(msg: string): void { this.statusMessage = msg; this.draw(); }

  async runAndRefresh(fn: () => Promise<any>, successMsg?: string): Promise<void> {
    try {
      await fn();
      this.lastGitError = undefined;
      await this.refreshQuiet();
      if (successMsg) this.statusMessage = successMsg;
    } catch (e) {
      if (e instanceof GitError) this.lastGitError = e.message;
      else this.lastGitError = String(e);
      await this.refreshQuiet().catch(() => { });
    }
  }

  async handleKey(key: string): Promise<void> {
    switch (key) {
      case 'g': return this.runAndRefresh(async () => { }, 'Refreshed');
      case 'q':
        this.running = false;
        return;
      case 'j': case '\x1b[B':
        if (this.buffer.cursor < this.buffer.rendered.length - 1) this.buffer.cursor++;
        return;
      case 'k': case '\x1b[A':
        if (this.buffer.cursor > 0) this.buffer.cursor--;
        return;
      case '\x04': // C-d
        this.buffer.cursor = Math.min(this.buffer.cursor + 20, this.buffer.rendered.length - 1);
        return;
      case '\x15': // C-u
        this.buffer.cursor = Math.max(this.buffer.cursor - 20, 0);
        return;
      case 'G':
        this.buffer.cursor = this.buffer.rendered.length - 1;
        return;
      case 'p':
        this.buffer.cursor = 0;
        return;
      case 'n': // next section
      case 'N': {
        const dir = key === 'n' ? 1 : -1;
        const cur = this.buffer.rendered[this.buffer.cursor]?.sectionPath.length ?? 0;
        let i = this.buffer.cursor + dir;
        while (i > 0 && i < this.buffer.rendered.length) {
          if (this.buffer.rendered[i].sectionPath.length <= cur) break;
          i += dir;
        }
        this.buffer.cursor = Math.max(0, Math.min(i, this.buffer.rendered.length - 1));
        return;
      }
      case 's': return this.stageAtPoint();
      case 'u': return this.unstageAtPoint();
      case 'S': return this.runAndRefresh(() => Git.stageAll(this.repoRoot), 'Staged all');
      case 'U': return this.runAndRefresh(() => Git.unstageAll(this.repoRoot), 'Unstaged all');
      case 'K': return this.discardAtPoint();
      case '\t': return this.visitAtPoint(); // expand diff / visit file
      case 'c': return this.commitMenu();
      case 'b': return this.branchMenu();
      case 'B': return this.branchCheckoutMenu();
      case 'M': return this.mergeMenu();
      case 'R': return this.rebaseMenu();
      case 'F': return this.fetchMenu();
      case 'f': return this.runAndRefresh(async () => Git.pull(this.repoRoot), 'Pulled');
      case 'P': return this.pushMenu();
      case 'y': return this.showRefs();
      case 'l': return this.logMenu();
      case 'd': case 'D': return this.diffMenu();
      case 'z': return this.stashMenu();
      case 't': return this.tagMenu();
      case 'm': return this.runAndRefresh(async () => { await Git.mergeBranch(this.repoRoot, await this.chooseRef('Merge from')); }, 'Merged');
      case 'r': return this.rebaseMenu();
      case 'V': return this.revertMenu();
      case 'A': return this.cherryPickMenu();
      case 'X': return this.resetMenu();
      case 'w': return this.worktreeMenu();
      case 'i': return this.ignoreMenu();
      case 'x': return this.runAndRefresh(async () => { await Git.resetMixed(this.repoRoot, 'HEAD'); }, 'Reset');
      case '?': return this.helpMenu();
      case 'h': return this.helpMenu();
      case '$': return this.showProcessBuffer();
      case 'Z': return this.undoMenu();
      case 'e': return this.ediffAtPoint();
      case 'E': return this.ediffAtPoint();
      case '&': return this.runAndRefresh(async () => {
        const cmd = await this.io.prompt('Shell command');
        await gitRun(this.repoRoot, ['sh', '-c', cmd]);
      });
      case ':': return this.runAndRefresh(async () => {
        const args = await this.io.prompt('Git command (args)');
        await gitRun(this.repoRoot, args.split(' ').filter(Boolean));
      }, 'Done');
      default:
        return;
    }
  }

  // ---------- at-point helpers ----------
  changeAtPoint(): { change: MagitChange; section: string } | undefined {
    const at = fileAtPoint(this.buffer);
    if (!at) return undefined;
    const find = (list: MagitChange[]) => list.find(c => c.file === at.file);
    const change = find(this.repo.indexChanges)
      ?? find(this.repo.workingTreeChanges)
      ?? find(this.repo.mergeChanges)
      ?? find(this.repo.untrackedFiles);
    if (change) return { change, section: at.sectionType };
    return undefined;
  }

  async stageAtPoint(): Promise<void> {
    const at = this.changeAtPoint();
    if (!at) { this.setStatus('No change at point'); return; }
    await this.runAndRefresh(() => Git.stage(this.repoRoot, at.change), `Staged ${at.change.file}`);
  }

  async unstageAtPoint(): Promise<void> {
    const at = this.changeAtPoint();
    if (!at) { this.setStatus('No change at point'); return; }
    if (at.change.status === ChangeStatus.Untracked) { this.setStatus('Cannot unstage untracked'); return; }
    await this.runAndRefresh(() => Git.unstage(this.repoRoot, at.change), `Unstaged ${at.change.file}`);
  }

  async discardAtPoint(): Promise<void> {
    const at = this.changeAtPoint();
    if (!at) { this.setStatus('No change at point'); return; }
    const ok = await this.io.confirm(`Kill ${at.section} ${at.change.file}?`);
    if (!ok) { this.setStatus('Abort'); return; }
    await this.runAndRefresh(() => Git.discard(this.repoRoot, at.change), `Discarded ${at.change.file}`);
  }

  async visitAtPoint(): Promise<void> {
    const at = fileAtPoint(this.buffer);
    const hash = hashAtPoint(this.buffer);
    if (at) {
      // show file diff
      const { stdout } = await gitRun(this.repoRoot, ['diff', '--no-color', '--', at.file]).catch(() => ({ stdout: '' }));
      this.io.setStatus(stdout || `No diff for ${at.file}`);
      return;
    }
    if (hash) {
      const diff = await Misc.commitShowDiff(this.repoRoot, hash);
      this.showTextBuffer(`Commit ${hash}`, diff);
      return;
    }
    this.setStatus('Nothing at point');
  }

  textBuffer: { title: string; text: string } | undefined;

  showTextBuffer(title: string, text: string): void {
    // simple pager: any key returns to status
    const lines = text.split('\n');
    const rows = process.stdout.rows ?? 40;
    let top = 0;
    const draw = () => {
      const view = lines.slice(top, top + rows - 2).join('\n');
      process.stdout.write(CLEAR_SCREEN + `${title}\n${view}\n-- (q to return) --\n`);
    };
    const pager = new TerminalIO(() => draw());
    (async () => {
      draw();
      while (true) {
        const key = await pager.readKey();
        if (key === 'q' || key === '\x1b' || key === '\x03') break;
        if (key === 'j' || key === '\x1b[B') top = Math.min(top + 1, Math.max(0, lines.length - rows + 2));
        if (key === 'k' || key === '\x1b[A') top = Math.max(0, top - 1);
        if (key === ' ') top = Math.min(top + rows - 2, Math.max(0, lines.length - rows + 2));
        draw();
      }
      this.draw();
    })();
  }

  async showRefs(): Promise<void> {
    const lines: string[] = [];
    lines.push(`Head: ${this.repo.HEAD?.commit?.slice(0, 7) ?? ''} ${this.repo.HEAD?.name ?? '(detached)'}`);
    this.repo.branches.forEach(b => lines.push(`branch  ${b.commit?.slice(0, 7)} ${b.name}`));
    this.repo.remotes.forEach(r => {
      lines.push(`remote  ${r.name} ${r.url ?? ''}`);
      r.branches.forEach(rb => lines.push(`  remote branch  ${rb.commit?.slice(0, 7)} ${rb.name}`));
    });
    this.repo.tags.forEach(t => lines.push(`tag     ${t.commit?.slice(0, 7)} ${t.name}`));
    this.showTextBuffer('Refs', lines.join('\n'));
  }

  // ---------- transient menus ----------
  async runMenu(menu: TransientMenu): Promise<void> {
    while (true) {
      this.setStatus(`${menu.title}\n${menu.render()}`);
      const raw = await this.io.readKey();
      const key = raw.length === 1 ? raw.toLowerCase() : raw;
      this.lastRawKey = raw;
      if (key === 'q' || raw === '\x1b' || raw === '\x03' || raw === 'RET') { this.statusMessage = ''; return; }
      const cmd = menu.find(key);
      if (cmd) {
        this.statusMessage = '';
        this.draw();
        try {
          await cmd.run();
          this.lastGitError = undefined;
        } catch (e) {
          this.lastGitError = e instanceof GitError ? e.message : String(e);
        }
        await this.refreshQuiet();
        return;
      }
    }
  }

  async chooseRef(prompt: string, opts: { showCurrent?: boolean; showHEAD?: boolean; remoteOnly?: boolean } = {}): Promise<string> {
    const items: Array<{ label: string; description?: string; meta: string }> = [];
    if (opts.showHEAD) items.push({ label: 'HEAD', description: this.repo.HEAD?.commit?.slice(0, 7), meta: 'HEAD' });
    if (opts.showCurrent && this.repo.HEAD?.name) items.push({ label: this.repo.HEAD.name, description: this.repo.HEAD.commit?.slice(0, 7), meta: this.repo.HEAD.name });
    const refs = this.repo.refs
      .filter(r => r.name !== this.repo.HEAD?.name && (!opts.remoteOnly || r.type === RefType.RemoteHead))
      .sort((a, b) => a.type - b.type);
    refs.forEach(r => items.push({ label: r.name, description: r.commit?.slice(0, 7), meta: r.name }));
    return showPickMenuWithFreeform(this.io, items, prompt);
  }

  async chooseCommit(prompt: string): Promise<string> {
    const items = this.repo.log.map(c => ({ label: c.hash.slice(0, 7), description: c.message, meta: c.hash }));
    return showPickMenuWithFreeform(this.io, items, prompt);
  }

  async chooseFile(prompt: string): Promise<string> {
    const all = [...this.repo.untrackedFiles, ...this.repo.workingTreeChanges, ...this.repo.indexChanges, ...this.repo.mergeChanges];
    const files = [...new Set(all.map(c => c.file))];
    const items = files.map(f => ({ label: f, meta: f }));
    return showPickMenuWithFreeform(this.io, items, prompt);
  }

  async commitMenu(): Promise<void> {
    const menu = new TransientMenu('Commit', [
      { key: 'c', description: 'commit', run: async () => {
          const msg = await this.io.prompt('Commit message');
          await runCommit(this.repoRoot, msg, {});
        } },
      { key: 'a', description: 'amend', run: async () => {
          const msg = await this.io.prompt('Amended message (empty to keep)');
          await runCommit(this.repoRoot, msg || undefined, { amend: true, reword: !msg });
        } },
      { key: 'e', description: 'extend', run: () => extendCommit(this.repoRoot) },
      { key: 'r', description: 'reword', run: () => rewordCommit(this.repoRoot) },
      { key: 'f', description: 'fixup', run: async () => {
          const ref = await this.chooseCommit('Fixup commit');
          await runCommit(this.repoRoot, undefined, { fixup: ref });
        } },
      { key: 's', description: 'squash', run: async () => {
          const ref = await this.chooseCommit('Squash into commit');
          await runCommit(this.repoRoot, undefined, { squash: ref });
        } },
      { key: 'F', description: 'fixup instant', run: async () => {
          const ref = await this.chooseCommit('Fixup commit');
          await runCommit(this.repoRoot, undefined, { fixup: ref });
          await Git.autosquashRebase(this.repoRoot, ref + '~');
        } },
      { key: 'S', description: 'squash instant', run: async () => {
          const ref = await this.chooseCommit('Squash commit');
          await runCommit(this.repoRoot, undefined, { squash: ref });
          await Git.autosquashRebase(this.repoRoot, ref + '~');
        } },
      { key: 'A', description: 'commit --all', run: async () => {
          const msg = await this.io.prompt('Commit message');
          await runCommit(this.repoRoot, msg, { all: true });
        } },
      { key: 'N', description: 'commit --no-verify', run: async () => {
          const msg = await this.io.prompt('Commit message');
          await runCommit(this.repoRoot, msg, { noVerify: true });
        } },
      { key: 'E', description: 'allow-empty', run: async () => {
          const msg = await this.io.prompt('Commit message');
          await runCommit(this.repoRoot, msg, { allowEmpty: true });
        } },
      { key: 'O', description: 'signoff', run: async () => {
          const msg = await this.io.prompt('Commit message');
          await runCommit(this.repoRoot, msg, { signoff: true });
        } },
    ]);
    await this.runMenu(menu);
  }

  async branchMenu(): Promise<void> {
    const menu = new TransientMenu('Branch', [
      { key: 'c', description: 'create', run: async () => {
          const name = await this.io.prompt('Branch name');
          await Git.createBranch(this.repoRoot, name);
        } },
      { key: 'b', description: 'checkout', run: async () => {
          const ref = await this.chooseRef('Checkout branch');
          await Git.checkoutBranch(this.repoRoot, ref);
        } },
      { key: 'n', description: 'create and checkout', run: async () => {
          const name = await this.io.prompt('New branch name');
          const from = await this.chooseRef('Starting point');
          await Git.createAndCheckoutBranch(this.repoRoot, name, from);
        } },
      { key: 'd', description: 'delete', run: async () => {
          const name = await this.chooseRef('Delete branch', { showCurrent: false });
          try { await Git.deleteBranch(this.repoRoot, name); }
          catch { const force = await this.io.confirm('Force delete?'); if (force) await Git.deleteBranch(this.repoRoot, name, true); }
        } },
      { key: 'r', description: 'rename', run: async () => {
          const oldName = await this.chooseRef('Rename branch', { showCurrent: true });
          const newName = await this.io.prompt('New name');
          await Git.renameBranch(this.repoRoot, oldName, newName);
        } },
      { key: 'u', description: 'set upstream', run: async () => {
          const upstream = await this.chooseRef('Upstream', { remoteOnly: true });
          await gitRun(this.repoRoot, ['branch', '--set-upstream-to', upstream]);
        } },
    ]);
    await this.runMenu(menu);
  }

  async branchCheckoutMenu(): Promise<void> {
    const ref = await this.chooseRef('Checkout', { showCurrent: true, showHEAD: false });
    if (ref) await this.runAndRefresh(() => Git.checkoutBranch(this.repoRoot, ref), `Checked out ${ref}`);
  }

  async mergeMenu(): Promise<void> {
    const menu = new TransientMenu('Merge', [
      { key: 'm', description: 'merge', run: async () => {
          const ref = await this.chooseRef('Merge from');
          await Git.mergeBranch(this.repoRoot, ref);
        } },
      { key: 'n', description: 'merge --no-ff', run: async () => {
          const ref = await this.chooseRef('Merge from');
          await Git.mergeBranch(this.repoRoot, ref, true);
        } },
      { key: 's', description: 'squash merge', run: async () => {
          const ref = await this.chooseRef('Squash merge from');
          await Git.mergeBranch(this.repoRoot, ref, false, true);
        } },
      { key: 'a', description: 'abort merge', run: () => Git.mergeAbort(this.repoRoot) },
    ]);
    await this.runMenu(menu);
  }

  async rebaseMenu(): Promise<void> {
    const menu = new TransientMenu('Rebase', [
      { key: 'r', description: 'rebase onto', run: async () => {
          const onto = await this.chooseRef('Rebase onto', { showHEAD: true });
          await Git.rebaseBranch(this.repoRoot, onto);
        } },
      { key: 'i', description: 'rebase -i onto', run: async () => {
          const onto = await this.chooseRef('Rebase -i onto', { showHEAD: true });
          await Git.rebaseBranch(this.repoRoot, onto, true);
        } },
      { key: 'p', description: 'rebase --preserve-merges', run: async () => {
          const onto = await this.chooseRef('Rebase onto');
          await gitRun(this.repoRoot, ['rebase', '--rebase-merges', onto]);
        } },
      { key: 'a', description: 'abort', run: () => Git.rebaseAbort(this.repoRoot) },
      { key: 'c', description: 'continue', run: () => Git.rebaseContinue(this.repoRoot) },
      { key: 's', description: 'skip', run: () => Git.rebaseSkip(this.repoRoot) },
      { key: 'e', description: 'edit todo (interactive)', run: async () => {
          // launch editor on git-rebase-todo via GIT_SEQUENCE_EDITOR
          const editor = process.env.EDITOR ?? 'vi';
          await gitRun(this.repoRoot, ['rebase', '-i', '--continue'], undefined);
          void editor;
        } },
      { key: 'A', description: 'autosquash', run: async () => {
          const onto = await this.chooseRef('Autosquash onto');
          await Git.autosquashRebase(this.repoRoot, onto);
        } },
    ]);
    await this.runMenu(menu);
  }

  async fetchMenu(): Promise<void> {
    const menu = new TransientMenu('Fetch', [
      { key: 'a', description: 'fetch --all', run: () => Git.fetchAll(this.repoRoot) },
      { key: 'p', description: 'fetch --prune', run: () => gitRun(this.repoRoot, ['fetch', '--prune', '--all']) },
      { key: 'f', description: 'fetch remote', run: async () => {
          const remote = await showPickMenu(this.io, this.repo.remotes.map(r => ({ label: r.name, meta: r.name })), 'Fetch remote');
          if (remote) await Git.fetchRemote(this.repoRoot, remote);
        } },
    ]);
    await this.runMenu(menu);
  }

  async pushMenu(): Promise<void> {
    const menu = new TransientMenu('Push', [
      { key: 'p', description: 'push', run: () => Git.push(this.repoRoot) },
      { key: 'u', description: 'push -u', run: async () => {
          const remote = await showPickMenu(this.io, this.repo.remotes.map(r => ({ label: r.name, meta: r.name })), 'Push to remote');
          await Git.push(this.repoRoot, remote ?? 'origin', this.repo.HEAD?.name, true);
        } },
      { key: 'f', description: 'push --force-with-lease', run: () => Git.push(this.repoRoot, undefined, undefined, false, true) },
      { key: 'm', description: 'push to remote/branch', run: async () => {
          const remote = await showPickMenu(this.io, this.repo.remotes.map(r => ({ label: r.name, meta: r.name })), 'Remote');
          const branch = await this.io.prompt('Branch');
          await Git.push(this.repoRoot, remote ?? 'origin', branch);
        } },
    ]);
    await this.runMenu(menu);
  }

  async logMenu(): Promise<void> {
    const menu = new TransientMenu('Log', [
      { key: 'l', description: 'HEAD log', run: async () => {
          const log = await Misc.getLog(this.repoRoot, { maxCount: 100 });
          this.showTextBuffer('Log: HEAD', log.map(c => `${c.hash.slice(0, 7)} ${c.authorDate?.slice(0, 10)} ${c.authorName} ${c.message}`).join('\n'));
        } },
      { key: 'o', description: 'reflog', run: async () => {
          const { stdout } = await gitRun(this.repoRoot, ['reflog', '-n', '100']);
          this.showTextBuffer('Reflog', stdout);
        } },
      { key: 'h', description: 'HEAD reflog', run: async () => {
          const { stdout } = await gitRun(this.repoRoot, ['reflog', 'show', 'HEAD', '-n', '100']);
          this.showTextBuffer('Reflog HEAD', stdout);
        } },
      { key: 'b', description: 'log branch', run: async () => {
          const ref = await this.chooseRef('Log branch');
          const log = await Misc.getLog(this.repoRoot, { maxCount: 100, refRange: ref });
          this.showTextBuffer(`Log: ${ref}`, log.map(c => `${c.hash.slice(0, 7)} ${c.message}`).join('\n'));
        } },
      { key: 'a', description: 'log --all', run: async () => {
          const log = await Misc.getLog(this.repoRoot, { maxCount: 200, all: true });
          this.showTextBuffer('Log: all', log.map(c => `${c.hash.slice(0, 7)} ${c.message}`).join('\n'));
        } },
      { key: 'f', description: 'log file', run: async () => {
          const file = await this.chooseFile('Log file');
          const log = await Misc.getLog(this.repoRoot, { maxCount: 100, file });
          this.showTextBuffer(`Log: ${file}`, log.map(c => `${c.hash.slice(0, 7)} ${c.message}`).join('\n'));
        } },
      { key: 'g', description: 'log --graph', run: async () => {
          const { stdout } = await gitRun(this.repoRoot, ['log', '--graph', '--oneline', '--all', '-n', '200']);
          this.showTextBuffer('Log: graph', stdout);
        } },
      { key: 'L', description: 'log range', run: async () => {
          const range = await this.io.prompt('Range (e.g. v1.0..HEAD)');
          const log = await Misc.getLog(this.repoRoot, { maxCount: 200, refRange: range });
          this.showTextBuffer(`Log: ${range}`, log.map(c => `${c.hash.slice(0, 7)} ${c.message}`).join('\n'));
        } },
    ]);
    await this.runMenu(menu);
  }

  async diffMenu(): Promise<void> {
    const menu = new TransientMenu('Diff', [
      { key: 'u', description: 'diff unstaged', run: async () => {
          const { stdout } = await gitRun(this.repoRoot, ['diff', '--no-color']);
          this.showTextBuffer('Diff: unstaged', stdout || '(no unstaged changes)');
        } },
      { key: 's', description: 'diff staged', run: async () => {
          const { stdout } = await gitRun(this.repoRoot, ['diff', '--cached', '--no-color']);
          this.showTextBuffer('Diff: staged', stdout || '(no staged changes)');
        } },
      { key: 'r', description: 'diff range', run: async () => {
          const range = await this.io.prompt('Diff range (e.g. HEAD~2..HEAD)');
          const { stdout } = await gitRun(this.repoRoot, ['diff', '--no-color', range]);
          this.showTextBuffer(`Diff: ${range}`, stdout);
        } },
      { key: 'p', description: 'diff paths', run: async () => {
          const file = await this.chooseFile('Diff file');
          const { stdout } = await gitRun(this.repoRoot, ['diff', '--no-color', '--', file]);
          this.showTextBuffer(`Diff: ${file}`, stdout);
        } },
      { key: 'w', description: 'diff working tree vs HEAD', run: async () => {
          const { stdout } = await gitRun(this.repoRoot, ['diff', 'HEAD', '--no-color']);
          this.showTextBuffer('Diff: worktree vs HEAD', stdout);
        } },
    ]);
    await this.runMenu(menu);
  }

  async stashMenu(): Promise<void> {
    const menu = new TransientMenu('Stash', [
      { key: 'z', description: 'stash', run: async () => {
          const msg = await this.io.prompt('Stash message (empty for auto)');
          await Git.stash(this.repoRoot, msg || undefined);
        } },
      { key: 'i', description: 'stash index (keep-index)', run: async () => {
          const msg = await this.io.prompt('Stash message');
          await Git.stashIndex(this.repoRoot, msg);
        } },
      { key: 'p', description: 'pop', run: async () => {
          const idx = await this.pickStash('Pop stash');
          if (idx !== undefined) await Git.stashPop(this.repoRoot, idx);
        } },
      { key: 'a', description: 'apply', run: async () => {
          const idx = await this.pickStash('Apply stash');
          if (idx !== undefined) await Git.stashApply(this.repoRoot, idx);
        } },
      { key: 'k', description: 'drop', run: async () => {
          const idx = await this.pickStash('Drop stash');
          if (idx !== undefined) await Git.stashDrop(this.repoRoot, idx);
        } },
      { key: 'b', description: 'branch', run: async () => {
          const name = await this.io.prompt('Branch name');
          const idx = await this.pickStash('Stash');
          if (idx !== undefined) await Git.stashBranch(this.repoRoot, name, idx);
        } },
    ]);
    await this.runMenu(menu);
  }

  async pickStash(prompt: string): Promise<number | undefined> {
    if (!this.repo.stashes.length) { this.setStatus('No stashes'); return undefined; }
    return showPickMenu(this.io, this.repo.stashes.map(s => ({ label: `stash@{${s.index}}`, description: s.message, meta: s.index })), prompt);
  }

  async tagMenu(): Promise<void> {
    const menu = new TransientMenu('Tag', [
      { key: 't', description: 'create', run: async () => {
          const name = await this.io.prompt('Tag name');
          if (!name) { this.setStatus('Abort'); return; }
          const ref = await this.chooseRef('On ref', { showHEAD: true });
          await Misc.createTag(this.repoRoot, name, ref);
        } },
      { key: 'a', description: 'create annotated', run: async () => {
          const name = await this.io.prompt('Tag name');
          const msg = await this.io.prompt('Message');
          await Misc.createTag(this.repoRoot, name, 'HEAD', msg);
        } },
      { key: 'd', description: 'delete', run: async () => {
          const items = this.repo.tags.map(t => ({ label: t.name, meta: t.name }));
          const tag = await showPickMenu(this.io, items, 'Delete tag');
          if (tag) await Misc.deleteTag(this.repoRoot, tag);
        } },
    ]);
    await this.runMenu(menu);
  }

  async revertMenu(): Promise<void> {
    const menu = new TransientMenu('Revert', [
      { key: 'V', description: 'revert commit(s)', run: async () => {
          const ref = await this.chooseCommit('Revert commit');
          await Git.revertCommit(this.repoRoot, ref);
        } },
      { key: 'c', description: 'continue', run: () => Git.revertContinue(this.repoRoot) },
      { key: 'a', description: 'abort', run: () => Git.revertAbort(this.repoRoot) },
    ]);
    await this.runMenu(menu);
  }

  async cherryPickMenu(): Promise<void> {
    const menu = new TransientMenu('Cherry Pick', [
      { key: 'A', description: 'cherry-pick', run: async () => {
          const ref = await this.chooseCommit('Cherry-pick commit');
          await Git.cherryPick(this.repoRoot, ref);
        } },
      { key: 'n', description: 'cherry-pick --no-commit', run: async () => {
          const ref = await this.chooseCommit('Cherry-pick commit');
          await Git.cherryPick(this.repoRoot, ref, true);
        } },
      { key: 'a', description: 'abort', run: () => Git.cherryPickAbort(this.repoRoot) },
    ]);
    await this.runMenu(menu);
  }

  async resetMenu(): Promise<void> {
    const menu = new TransientMenu('Reset', [
      { key: 's', description: 'reset --soft', run: async () => {
          const ref = await this.chooseRef('Reset soft to', { showHEAD: true });
          await Git.resetSoft(this.repoRoot, ref);
        } },
      { key: 'm', description: 'reset --mixed', run: async () => {
          const ref = await this.chooseRef('Reset mixed to', { showHEAD: true });
          await Git.resetMixed(this.repoRoot, ref);
        } },
      { key: 'h', description: 'reset --hard', run: async () => {
          const ref = await this.chooseRef('Reset hard to', { showHEAD: true });
          const ok = await this.io.confirm(`Reset hard to ${ref}? Uncommitted changes will be lost`);
          if (!ok) { this.setStatus('Abort'); return; }
          await Git.resetHard(this.repoRoot, ref);
        } },
      { key: 'i', description: 'reset index', run: async () => {
          const ref = await this.chooseRef('Reset index to', { showHEAD: true });
          await Git.resetIndex(this.repoRoot, ref);
        } },
    ]);
    await this.runMenu(menu);
  }

  async worktreeMenu(): Promise<void> {
    const menu = new TransientMenu('Worktree', [
      { key: 'a', description: 'add', run: async () => {
          const dir = await this.io.prompt('Worktree directory');
          const branch = await this.chooseRef('Branch', { showHEAD: true });
          await Misc.worktreeAdd(this.repoRoot, dir, branch);
        } },
      { key: 'k', description: 'delete', run: async () => {
          const list = await Misc.worktreeList(this.repoRoot);
          const items = list.map(l => ({ label: l.split(/\s+/)[0], meta: l.split(/\s+/)[0] }));
          const wt = await showPickMenu(this.io, items, 'Delete worktree');
          if (wt) await Misc.worktreeDelete(this.repoRoot, wt);
        } },
      { key: 'l', description: 'list', run: async () => {
          const list = await Misc.worktreeList(this.repoRoot);
          this.showTextBuffer('Worktrees', list.join('\n'));
        } },
    ]);
    await this.runMenu(menu);
  }

  async ignoreMenu(): Promise<void> {
    const file = await this.chooseFile('Ignore file');
    if (!file) return;
    await Misc.ignoreFile(this.repoRoot, file);
    this.setStatus(`Ignored ${file}`);
    await this.refreshQuiet();
  }

  async ediffAtPoint(): Promise<void> {
    const at = this.changeAtPoint();
    if (!at) { this.setStatus('No file at point'); return; }
    // launch external merge tool on the file
    await this.runAndRefresh(() => Git.resolveFileWithMergetool(this.repoRoot, at.change.file), 'Merge tool finished');
  }

  async helpMenu(): Promise<void> {
    const help = [
      'tsmagit key bindings',
      '',
      'Navigation:',
      '  n/p    next/previous section      j/k or arrows  line down/up',
      '  C-d/C-u page down/up             G/g-goto       bottom',
      '',
      'Status actions:',
      '  g      refresh                   q      quit',
      '  s      stage at point            u      unstage at point',
      '  S      stage all                 U      unstage all',
      '  K      discard at point          TAB    show diff at point',
      '',
      'Transient menus:',
      '  c commit   b branch    B checkout  M merge    R/r rebase',
      '  F fetch    f pull      P push      l log      d diff',
      '  z stash    t tag       V revert    A cherry-pick  X reset',
      '  w worktree i ignore   y refs      ? this help',
      '',
      'Misc:',
      '  &      shell command             :      run git command',
      '  e      mergetool at point        $      process log',
    ].join('\n');
    this.showTextBuffer('Help', help);
  }

  async showProcessBuffer(): Promise<void> {
    this.showTextBuffer('Process log', processLog.join('\n') || '(no git commands yet)');
  }

  async undoMenu(): Promise<void> {
    const menu = new TransientMenu('Wip/Undo', [
      { key: 'u', description: 'undo last change (reflog -1 hard reset)', run: async () => {
          await gitRun(this.repoRoot, ['reset', '--hard', 'HEAD@{1}']);
        } },
    ]);
    await this.runMenu(menu);
  }
}

export const processLog: string[] = [];

// hook into runner to log commands
const origRun = gitRun;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(module as any).exports.__log = processLog;

export async function launch(repoPath?: string): Promise<void> {
  const root = findRepoRoot(repoPath);
  if (!root) {
    console.error('Not a git repository. Run inside a repo or use `tsmagit init`.');
    process.exit(1);
  }
  const app = new MagitApp(root);
  await app.start();
}
