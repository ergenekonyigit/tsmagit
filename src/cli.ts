#!/usr/bin/env node
// Utility subcommands (init/clone) plus the shared help/version output.
// bin/tsmagit.js is the sole entry point: it routes these subcommands here and
// launches the interactive TUI itself (dist/ui/tui). This module stays
// app-independent (no imports from ui/) and also runs standalone as dist/cli.js.
import { initRepo, cloneRepo } from './commands/misc';
import * as fs from 'fs';
import * as path from 'path';

function readVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const HELP = [
  "tsmagit — It's Magit! for the rest of us (terminal port in TypeScript)",
  '',
  'Usage:',
  '  tsmagit [path]          open the magit interface for path (default: cwd)',
  '  tsmagit <command>       run a utility subcommand',
  '',
  'Commands:',
  '  init [dir]              initialize a git repository',
  '  clone <url> [dir]       clone a repository',
  '  --version, -v           print version',
  '  --help, -h              this help',
  '',
  'Run tsmagit inside a git repository to get the full magit experience.',
  '',
  'Key bindings (inside the TUI):',
  '  g refresh   TAB cycle section   RET visit thing   q quit',
  '  s stage     u unstage     S stage all   U unstage all   k discard',
  '  c commit    b branch      z stash       P push   F pull   f fetch',
  '  m merge     r rebase      V revert      A cherry-pick     X reset',
  '  l log       d diff        t tag         M remote  Z worktree',
  '  y refs      i ignore      B bisect      ? full dispatch menu',
].join('\n');

export async function runCli(argv: string[]): Promise<void> {
  const command = argv[0];
  switch (command) {
    case 'init': {
      const dir = argv[1] ?? process.cwd();
      await initRepo(path.resolve(dir));
      console.log(`Initialized empty Git repository in ${dir}`);
      return;
    }
    case 'clone': {
      const url = argv[1];
      if (!url) throw new Error('usage: tsmagit clone <url> [dir]');
      await cloneRepo(url, argv[2]);
      return;
    }
    case '--version':
    case '-v':
      console.log(`tsmagit ${readVersion()}`);
      return;
    case '--help':
    case '-h':
      console.log(HELP);
      return;
    default:
      throw new Error(
        command ? `Unknown command: ${command}. Try --help.` : 'No command given. Try --help.'
      );
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
