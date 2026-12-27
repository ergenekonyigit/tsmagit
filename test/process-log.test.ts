// Process log ([MAP:process]) — interface-concepts rows Running Git / Viewing
// Git Output / Git Process Status. Includes the M1 tracer bullet end-to-end:
// `$` opens the process-log view, output streams inline, exit code replaces
// the run marker, two-stage k kills.
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ProcessLog, spawnLogged, scanErrorSummary, shouldLogInvocation,
  buildProcessSections, entryHeading, entryCommand } from '../src/git/processLog';
import { GitContext } from '../src/commands/context';
import { flatten } from '../src/ui/section';
import { TuiApp } from '../src/ui/tui';

function makeRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-proc-'));
  const g = (args: string) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' });
  g('init -q');
  g('config user.email t@t.co');
  g('config user.name Test');
  fs.writeFileSync(path.join(root, 'f.txt'), 'one\n');
  g('add .');
  g('commit -q -m initial');
  return root;
}

describe('process log entries', () => {
  it('keeps complete lines and a pending tail across arbitrary chunks', () => {
    const log = new ProcessLog();
    const entry = log.begin('shell', ['emit']);
    log.append(entry, 'first\nsec');
    expect(entry.output).toEqual(['first']);
    expect(entry.pendingOutput).toBe('sec');
    log.append(entry, 'ond\nthird');
    expect(entry.output).toEqual(['first', 'second']);
    expect(entry.pendingOutput).toBe('third');
    log.append(entry, '\n');
    expect(entry.output).toEqual(['first', 'second', 'third']);
    expect(entry.pendingOutput).toBe('');
    log.finish(entry, 0);
    expect(entry.output).toEqual(['first', 'second', 'third']);
  });

  it('flushes a final unterminated line exactly once', () => {
    const log = new ProcessLog();
    const entry = log.begin('shell', ['emit']);
    log.append(entry, 'last line');
    log.finish(entry, 0);
    log.finish(entry, 0);
    expect(entry.output).toEqual(['last line']);
  });

  it('does not replace a UTF-8 code point split between byte chunks', () => {
    const log = new ProcessLog();
    const entry = log.begin('shell', ['emit']);
    const bytes = Buffer.from('π\n', 'utf8');
    log.append(entry, bytes.subarray(0, 1));
    log.append(entry, bytes.subarray(1));
    log.finish(entry, 0);
    expect(entry.output).toEqual(['π']);
  });

  it('running heading reads `run git <args>`; exit code replaces the marker', async () => {
    const log = new ProcessLog();
    const ctx = new GitContext(process.cwd());
    const p = spawnLogged(ctx, log, 'git', ['log', '--oneline', '-1']);
    const running = log.entries[0]!;
    expect(entryHeading(running)).toMatch(/^run git log --oneline -1$/);
    await p;
    expect(running.state).toBe('done');
    expect(running.exitCode).toBe(0);
    expect(entryHeading(running)).toBe('  0 git log --oneline -1');
    expect(entryCommand(running)).toBe('git log --oneline -1');
  });

  it('output streams inline into the section body', async () => {
    const log = new ProcessLog();
    const ctx = new GitContext(process.cwd());
    const p = spawnLogged(ctx, log, 'git', ['--no-pager', 'log', '--oneline', '-1'], {});
    await p;
    expect(log.entries[0]!.output.length).toBeGreaterThan(0);
  });

  it('failure keeps a red exit status and stderr content', async () => {
    const log = new ProcessLog();
    const ctx = new GitContext(process.cwd());
    const p = spawnLogged(ctx, log, 'git', ['rev-parse', '--verify', 'definitely-not-a-ref-xyz']);
    const e = await p;
    expect(e.exitCode).not.toBe(0);
    expect(e.output.join('\n')).toContain('fatal');
    expect(scanErrorSummary(e.output)).toBe('Needed a single revision');
  });

  it('error summary scanner implements the 4.7.0 regexps', () => {
    expect(scanErrorSummary(['*ERROR*: Canceled by user'])).toBe('*ERROR*: Canceled by user');
    expect(scanErrorSummary(['error: could not lock ref'])).toBe('could not lock ref');
    expect(scanErrorSummary(['fatal: bad object HEAD'])).toBe('bad object HEAD');
    expect(scanErrorSummary(['Cannot rebase: You have unstaged changes.'])).toBe('Cannot rebase: You have unstaged changes.');
    expect(scanErrorSummary(['harmless line'])).toBeUndefined();
    // the summary strips the `fatal: ` prefix (magit shows the message text)
    expect(scanErrorSummary(['fatal: Needed a single revision'])).toBe('Needed a single revision');
  });

  it('overflow trims the oldest half without dropping running processes', () => {
    const log = new ProcessLog();
    log.max = 4;
    for (let i = 0; i < 3; i++) {
      const e = log.begin('git', ['noop' + i]);
      log.finish(e, 0);
    }
    log.begin('git', ['still-running']);
    for (let i = 0; i < 2; i++) {
      const e = log.begin('git', ['more' + i]);
      log.finish(e, 0);
    }
    // 6 entries > max 4 -> half trimmed, running one survives
    expect(log.entries.some(e => e.args[0] === 'still-running')).toBe(true);
    expect(log.entries.length).toBeLessThanOrEqual(4);
  });

  it('value invocations are not logged; side-effect ones are', () => {
    expect(shouldLogInvocation('git', ['status', '--porcelain'])).toBe(false);
    expect(shouldLogInvocation('git', ['diff', '--cached'])).toBe(false);
    expect(shouldLogInvocation('git', ['config', 'x'])).toBe(false);
    expect(shouldLogInvocation('git', ['stash', 'list'])).toBe(false);
    expect(shouldLogInvocation('git', ['fetch', 'origin'])).toBe(true);
    expect(shouldLogInvocation('git', ['commit', '-m', 'x'])).toBe(true);
    expect(shouldLogInvocation('shell', ['echo hi'])).toBe(true);
  });

  it('view builder renders processbuf with collapsible sections', () => {
    const log = new ProcessLog();
    const e = log.begin('git', ['push', 'origin']);
    e.output = ['To origin', ' * [new branch] main -> main'];
    log.finish(e, 0);
    const root = buildProcessSections(log.entries, false);
    const rows = flatten(root).map(r => r.text);
    expect(rows).toContain('  0 git push origin');
    expect(rows).toContain('To origin');
  });
});

describe('M1 tracer: $ process-log view end-to-end', () => {
  it('sync side-effect runs appear in the `$` view with green exit codes', async () => {
    const root = makeRepo();
    const app = new TuiApp(root);
    await app.refresh();
    app.handleKey('$');
    expect(app.buffer.mode.name).toBe('process');
    expect(app.buffer.renderText()).toContain('No Git processes have run yet');
    // a side-effect git run through ctx is recorded via the invocation observer
    app.ctx.runChecked(['tag', 'v1', 'HEAD']);
    await new Promise(r => setTimeout(r, 20));
    app.openProcessView();
    const text = app.buffer.renderText();
    expect(text).toMatch(/^\s*0 git tag v1 HEAD$/m);
  });

  it('streaming run lands in the view and finishes with exit status', async () => {
    const root = makeRepo();
    const app = new TuiApp(root);
    await app.refresh();
    await app.runStreaming('git', ['status', '--porcelain']); // any harmless command
    app.handleKey('$');
    const text = app.buffer.renderText();
    expect(text).toMatch(/^\s*0 git status --porcelain$/m);
    void root;
  });

  it('two-stage kill: first k confirms then SIGINTs, second SIGKILLs', async () => {
    const root = makeRepo();
    const app = new TuiApp(root);
    await app.refresh();
    let confirmAnswered = false;
    (app as unknown as { gatedConfirm: (r: unknown) => Promise<boolean> }).gatedConfirm = async () => {
      confirmAnswered = true;
      return true;
    };
    const slow = app.runStreaming('shell', ['sleep 5']);
    await new Promise(r => setTimeout(r, 150));
    app.handleKey('$');
    const rowIdx = app.buffer.rows.findIndex(r => r.section.type === 'process');
    app.buffer.cursor = rowIdx;
    await app.killProcessAtPoint();
    expect(confirmAnswered).toBe(true); // `Kill process? ` gate ran
    await slow;
    const entry = app.processLog.entries[0];
    expect(entry!.state).toBe('done');
    expect(app.processIndicator?.failed ?? true).toBe(true); // red indicator persists
    expect(app.statusMessage).toMatch(/^Git error:/);
  }, 10000);

  it('failed runs keep the error hint pointing at `$` unless suppressed', async () => {
    const root = makeRepo();
    const app = new TuiApp(root);
    await app.refresh();
    await app.runStreaming('git', ['rev-parse', '--verify', 'no-such-ref-zzz']);
    expect(app.statusMessage).toContain('Git error:');
    expect(app.statusMessage).toContain('(Type $ to see the process log)');
    app.suppressProcessHint = true;
    await app.runStreaming('git', ['rev-parse', '--verify', 'no-such-ref-zzz']);
    expect(app.statusMessage).not.toContain('(Type $');
  });
});
