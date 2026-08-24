// Utility CLI dispatcher: subcommand routing, usage errors, help/version output.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from '../src/cli';

describe('runCli', () => {
  let log: string[];
  let err: string[];

  beforeEach(() => {
    log = [];
    err = [];
    vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => log.push(String(msg)));
    vi.spyOn(console, 'error').mockImplementation((msg?: unknown) => err.push(String(msg)));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('init creates a git repository in the given directory', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-cli-init-'));
    await runCli(['init', dir]);
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
    expect(log[0]).toContain(`Initialized empty Git repository in ${dir}`);
  });

  it('init defaults to cwd when no directory is given', async () => {
    const cwd = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-cli-cwd-'));
    process.chdir(dir);
    try {
      await runCli(['init']);
      expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
    } finally {
      process.chdir(cwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clone without a url reports usage and fails', async () => {
    await expect(runCli(['clone'])).rejects.toThrow('usage: tsmagit clone <url> [dir]');
  });

  it('unknown commands are rejected with a hint', async () => {
    await expect(runCli(['frobnicate'])).rejects.toThrow('Unknown command: frobnicate. Try --help.');
  });

  it('empty argv is rejected with a hint', async () => {
    await expect(runCli([])).rejects.toThrow('No command given. Try --help.');
  });

  it('--version prints the version', async () => {
    for (const flag of ['--version', '-v']) {
      log = [];
      await runCli([flag]);
      expect(log[0]).toMatch(/^tsmagit \d+\.\d+\.\d+$/);
    }
  });

  it('--help prints the shared help covering subcommands and TUI keys', async () => {
    for (const flag of ['--help', '-h']) {
      log = [];
      await runCli([flag]);
      const text = log.join('\n');
      expect(text).toContain('init [dir]');
      expect(text).toContain('clone <url>');
      expect(text).toContain('Key bindings');
    }
  });
});
