# tsmagit

It's Magit! ...for the terminal, written in TypeScript. A 1:1 port of the
magit (https://github.com/magit/magit) UX, informed by the VS Code port
(https://github.com/kahole/edamagit) and structured as a standalone CLI like
https://github.com/modem-dev/hunk.

## Install / Run

    npm install        # dev dependency: typescript only
    npm run build
    node dist/cli.js   # inside any git repo

Or link it globally:

    npm link
    tsmagit            # launches the interactive status buffer

## Key bindings (status buffer)

- g refresh, q quit, j/k or arrows move line, n/p next/prev section, C-d/C-u page
- s stage at point, u unstage at point, S/U stage/unstage all, K discard at point
- TAB show diff at point
- Transients: c commit, b branch, B checkout, M merge, R/r rebase, F fetch,
  f pull, P push, l log, d diff, z stash, t tag, V revert, A cherry-pick,
  X reset, w worktree, i ignore, y refs, ? help
- & shell command, : run git command, e mergetool at point

## Architecture

- src/git — runner + status model ported from edamagit's internalMagitStatus
- src/views — section-based buffer rendering (magit-section equivalent)
- src/ui — transient menus and the main keymap loop
- src/commands — git command layer (staging, commit, rebase, stash, ...)
