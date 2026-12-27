# tsmagit

**It's Magit! for the rest of us** — a terminal port of [Magit](https://github.com/magit/magit),
the legendary Git interface, written in TypeScript with zero runtime dependencies.

tsmagit brings the magit workflow to any terminal: a section-based status buffer,
transient popup menus with the same key bindings, and dwim (do-what-I-mean) actions
on the thing at point.

## Install

Requires **Node.js >= 18** and **git** on your `PATH`.

```bash
npm install -g tsmagit
```

Or run without installing globally:

```bash
npx tsmagit
```

### From source

```bash
git clone https://github.com/ergenekonyigit/tsmagit.git
cd tsmagit
npm install
npm run build
npm link          # puts `tsmagit` on your PATH
```

## Run

```bash
cd any/git/repo
tsmagit           # opens the status buffer
```

## Key bindings

Essential commands:

| Key | Action |
|-----|--------|
| `g` | Refresh current buffer |
| `TAB` | Toggle/cycle section at point |
| `RET` | Visit thing at point |
| `q` | Quit |
| `?` | Full dispatch menu (all commands) |

Applying changes:

| Key | Action |
|-----|--------|
| `s` | Stage file/hunk at point |
| `u` | Unstage file/hunk at point |
| `S` | Stage all |
| `U` | Unstage all |
| `k` | Discard file/hunk at point |

Transient prefixes (same letters as magit):

| Key | Menu | Key | Menu |
|-----|------|-----|------|
| `c` | Committing | `P` | Pushing |
| `b` | Branching | `F` | Pulling |
| `z` | Stashing | `f` | Fetching |
| `m` | Merging | `r` | Rebasing |
| `V` | Reverting | `A` | Cherry-picking |
| `X` | Resetting | `l` | Logging |
| `d` | Diffing | `t` | Tagging |
| `M` | Remoting | `Z` | Worktrees |
| `y` | Show refs | `i` | Ignore |
| `B` | Bisecting | `!` | Run git/shell command |

Inside every transient menu: `-a`-style keys toggle arguments (e.g. commit `-a`
= stage all), `ESC`/`q` cancels.

Navigation: `j`/`C-n` down, `C-p` up, arrows, `C-d`/`C-u` or `<prior>`/`<next>`
page, `p`/`<home>` top, `G`/`<end>` bottom.

## Architecture

A 1:1 port of magit's model, layer by layer:

| Magit | tsmagit |
|-------|---------|
| `magit-section.el` | `src/ui/section.ts` — hierarchical sections, hidden state, value bindings |
| `magit-mode.el` / buffers | `src/ui/bufferModel.ts` — named buffers, cursor, scroll, paint |
| `magit-transient.el` | `src/transient/engine.ts` + `menus.ts` — popup menus & argument toggles |
| `magit-status.el` | `src/buffers/statusView.ts` |
| `magit-process.el` / `magit-git.el` | `src/git/runner.ts`, `src/commands/context.ts` |
| `magit-apply.el` | `src/commands/apply.ts` (stage/unstage/discard via `git apply`) |
| `magit-commit.el`, `magit-branch.el`, … | `src/commands/*.ts` |
| faces | `src/ui/faces.ts` |
| TUI renderer | `src/ui/screen.ts` — cell-based double-buffered ANSI screen (no deps) |

The application core lives in `src/ui/tui.ts`: an input router that dispatches
keys to buffers, overlays (prompt/confirm/pick lists) and the transient engine,
with suspend/resume support so `$EDITOR`, `git rebase -i` and `git mergetool`
can take over the terminal exactly like in magit.

## Tests

```bash
npm test           # vitest suite: unit + integration + E2E flows on real repos
```

The test-suite drives real git repositories end-to-end: staging, hunk-level
apply, commits (including `--fixup`/instant fixup flows), branch lifecycle,
stash roundtrips, tags, cherry-pick/revert/reset, merges, remote push/pull/fetch
against bare remotes, worktrees, notes and .gitignore handling.

## References

- [magit/magit](https://github.com/magit/magit) — the original Emacs Magit
- [kahole/edamagit](https://github.com/kahole/edamagit) — VS Code variant, used as a secondary reference for the git layer
- [modem-dev/hunk](https://github.com/modem-dev/hunk) — inspiration for the standalone CLI packaging

## License

[GPL-3.0-or-later](LICENSE) (matches magit's license; this is a behavioral port of its UX).
