#!/usr/bin/env node
// tsmagit utility CLI: app-independent subcommands only.
// The interactive TUI is launched solely via bin/tsmagit.js -> dist/ui/tui.
import { initRepo, cloneRepo } from './commands/misc';
import * as path from 'path';

const args = process.argv.slice(2);
const command = args[0];

async function main(): Promise<void> {
  switch (command) {
    case 'init': {
      const dir = args[1] ?? process.cwd();
      await initRepo(path.resolve(dir));
      console.log(`Initialized empty Git repository in ${dir}`);
      return;
    }
    case 'clone': {
      const url = args[1];
      if (!url) { console.error('usage: tsmagit clone <url> [dir]'); process.exit(1); }
      await cloneRepo(url, args[2]);
      return;
    }
    case '--version':
    case '-v':
      console.log('tsmagit 0.1.0');
      return;
    case '--help':
    case '-h':
      console.log([
        'Usage: tsmagit [command]',
        '',
        'Commands:',
        '  init [dir]      Initialize a git repository',
        '  clone <url>     Clone a repository',
        '',
        'Run tsmagit (no arguments, via the bin entry) inside a git repo',
        'to get the full magit experience.',
      ].join('\n'));
      return;
    default:
      console.error(command ? `Unknown command: ${command}. Try --help.` : 'No command given. Try --help.');
      process.exit(1);
  }
}

main().catch(err => {
  console.error(err?.message ?? err);
  process.exit(1);
});
