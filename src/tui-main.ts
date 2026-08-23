#!/usr/bin/env node
// Entry for the new-generation TUI.
const { launchTui } = require('./ui/tui');
launchTui().catch((err: Error) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
