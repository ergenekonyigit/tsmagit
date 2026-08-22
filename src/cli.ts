#!/usr/bin/env node
// tsmagit CLI entry point (like modem-dev/hunk's bin)
import { initRepo } from './commands/misc';
import { findRepoRoot } from './git/runner';
import * as path from 'path';

const args = process.argv.slice(2);
const command = args[0];

async function main(): Promise<void> {
  if (!command || command === 'status') {
    const { launch } = await import('./ui/app');
    await launch();
    return;
  }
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
      const { cloneRepo } = await import('./commands/misc');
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
        '  status          Launch the interactive magit-style status buffer (default)',
        '  init [dir]      Initialize a git repository',
        '  clone <url>     Clone a repository',
        '',
        'Run tsmagit inside a git repo to get the full magit experience.',
      ].join('\n'));
      return;
    default: {
      // maybe a path was passed: tsmagit /some/repo
      const root = findRepoRoot(command);
      if (root) {
        const { launch } = await import('./ui/app');
        await launch(root);
        return;
      }
      console.error(`Unknown command: ${command}. Try --help.`);
      process.exit(1);
    }
  }
}

main().catch(err => {
  console.error(err?.message ?? err);
  process.exit(1);
});
