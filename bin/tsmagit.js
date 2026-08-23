#!/usr/bin/env node
// tsmagit launcher: routes to the new TUI (default) or utility subcommands.
const path = require('path');
const args = process.argv.slice(2);
const command = args[0];

async function main() {
  if (command === '--version' || command === '-v') {
    console.log('tsmagit 0.1.0');
    return;
  }
  if (command === '--help' || command === '-h') {
    console.log([
      'tsmagit — It\'s Magit! for the rest of us (terminal port in TypeScript)',
      '',
      'Usage: tsmagit [path]',
      '',
      'Run tsmagit inside a git repository to open the magit status buffer.',
      '',
      'Key bindings (inside the TUI):',
      '  g refresh   TAB cycle section   RET visit thing   q quit',
      '  s stage     u unstage     S stage all   U unstage all   k discard',
      '  c commit    b branch      z stash       P push   F pull   f fetch',
      '  m merge     r rebase      V revert      A cherry-pick     X reset',
      '  l log       d diff        t tag         M remote  Z worktree',
      '  y refs      i ignore      B bisect      ? full dispatch menu',
      '',
      'Subcommands:',
      '  --version, -v   print version',
      '  --help, -h      this help',
    ].join('\n'));
    return;
  }
  {
    const { launchTui } = require('../dist/ui/tui');
    const target = command ? path.resolve(command) : process.cwd();
    await launchTui(target);
    return;
  }
}

main().catch(err => {
  console.error(err?.message ?? err);
  process.exit(1);
});
