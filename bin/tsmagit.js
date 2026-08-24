#!/usr/bin/env node
// tsmagit launcher — the sole entry point. Utility subcommands (init/clone,
// help, version) route to the dispatcher in dist/cli; every other argument
// opens the interactive TUI.
const path = require('path');
const args = process.argv.slice(2);
const command = args[0];

async function main() {
  if (
    command === 'init' || command === 'clone' ||
    command === '--version' || command === '-v' ||
    command === '--help' || command === '-h'
  ) {
    const { runCli } = require('../dist/cli');
    await runCli(args);
    return;
  }
  const { launchTui } = require('../dist/ui/tui');
  await launchTui(command ? path.resolve(command) : process.cwd());
}

main().catch(err => {
  console.error(err?.message ?? err);
  process.exit(1);
});
