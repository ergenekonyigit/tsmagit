# Terminal mappings

How Emacs-coupled magit behaviors translate into tsmagit's terminal environment.
Ruled by [Decide terminal mappings for Emacs-specific behaviors](../../.scratch/magit-parity/issues/10-grill-terminal-mappings-for-emacs-behaviors.md);
standing preference operationalized here: `$EDITOR` handoff + built-in overlays,
hunk.dev-inspired idioms where useful.

Matrix notes cite these rules by tag (`[MAP:editor]`) instead of restating them;
per-row application (which status a row earns) still follows [TEMPLATE.md](TEMPLATE.md).

## Category rules

### `[MAP:editor]` — Editor handoff

Editing touchpoints (commit message, rebase todo, merge message, tag/notes text)
suspend the TUI and spawn an external editor on the same file git would use.
Resolution chain: `GIT_EDITOR` > `core.editor` > `VISUAL` > `EDITOR` > `vi`
(git's own chain). Exit 0 = operation proceeds; any other exit = canceled. When no
editor is resolvable: error + hint; no built-in fallback editor is shipped.
Divergence from magit: the staged diff cannot sit beside the commit-message editor
(single pane) — it is rendered immediately *before* launching `$EDITOR`.

### `[MAP:ediff]` — Ediff flows split by function

No Ediff reimplementation. **Show** variants (`E u/i/w/c/z`, range compares) collapse
into the internal diff viewer — they are just "diff X vs Y". **Resolve/stage**
variants go to terminal tooling: `e` on an unmerged file and `E m` open the file in
`$EDITOR` (cursor positioning best-effort); `E M` rebuilds the file from sides+base
natively (keeping the `.orig`-backup parity); `E t` suspends and runs
`git mergetool`; `E s` drops to plain stage/unstage commands. Pure-Ediff UI rows
are `n/a-emacs`.

### `[MAP:visit]` — Visiting files & blobs

Default "visit" target for blobs/diffs is the internal read-only pager view;
`p`/`n` (blob-previous/next) navigate inside it. Only *worktree* file edits suspend
to `$EDITOR`. RET position-mapping (open at the line at point) is best-effort via
`+LINE` where the editor supports it. Window/frame variants
(`*-other-window`, `*-other-frame`, repolist `5`) and gravatars are `n/a-emacs`.

### `[MAP:completion]` — Completion & selection prompts

Built-in pick list with substring typeahead filtering; no fuzzy scoring
(zero-dependency constraint). The default candidate sits preselected on top; RET
confirms it — matching magit's combined completion+confirmation prompt; Esc/C-g
aborts deliberately (magit's C-g semantics). Multi-select is never a prompt feature:
region-based selection over sibling sections remains a sections-model concern.

### `[MAP:process]` — Process & output surface

A persistent per-repo process log view lives behind `$`: last 32 invocations
(`magit-process-log-max` parity; overflow trims the oldest half, never removing
sections of still-running processes). Each invocation is one collapsible section
whose heading reads literally `run git <args>` while running; output streams
inline as the section body. On completion the `run` marker is replaced by the
right-aligned 3-char exit code, green when 0, red otherwise
(` 0 git push origin`). Empty output collapses to the heading alone; success
collapses output when the log view is not on screen; failures stay expanded;
`TAB` toggles any entry and no `RET` binding exists. Entries carry no timestamp;
if cwd differs from topdir the relative path prefixes the command; the full
command line is always shown (magit's tooltip-dependent global-arguments
ellipsis is n/a-terminal). There is no spinner/progress animation — magit has
none either (documented non-feature).

The footer bar carries the running indicator (mode-line analog): text
` git <first subcommand>` with remaining arguments hidden, emphasized while
running, removed immediately on success; on failure it turns red and persists
until the next refresh. "Running git …" at start and "… finished" on normal
completion are status-line messages (echo-area analogs), never log-buffer lines.
Failures additionally emit a one-line status message `Git error: <summary>` plus
a suppressible hint pointing at `$`; the summary is scanned from output
(`^\*ERROR\*: Canceled by user$`, `^(error|fatal|git): (.*)$`,
`^(Cannot rebase:.*)$`) and no separate error buffer opens. `k` is two-stage:
the first press confirms `Kill process? ` then sends SIGINT; a second press
SIGKILLs without asking; the entry then shows the signal/exit number in red with
no extra "killed" marker text. Streaming runs capture stdout/stderr through
pipes so output can flow into the log view, while stdin stays inherited;
signal deaths report shell-style `128+N` (SIGINT 130, SIGKILL 137). Without a
pty, git's interactive terminal credential prompt cannot render — a pty would
break the zero-dependency constraint (magit's
`magit-process-connection-type` defaults to t) — so credentials must resolve
through git's non-interactive machinery (`credential.helper`,
`GIT_ASKPASS`/`SSH_ASKPASS`, cached helpers). **Amendment (2026-08-23,
M1):** the earlier "network operations inherit stdio" sentence is superseded by
this pipe+helper transport; post-run auto-refresh preserved. Magit's
sync-vs-async UX contract is adopted as **normative**: staging-like operations
block until refresh (point-repositioning parity); network operations stream
without blocking.

### `[MAP:confirm]` — Confirmation & prompt wordings

Destructive-action gating ports magit's framework verbatim. Prompt wordings are
adopted exactly as in 4.7.0 lisp (inventory:
`.scratch/magit-kickoff/research/prompt-wordings.md`) — trailing `? `,
sentence spacing and capitalization included; face-driven emphasis (bold `Hard
reset`) renders as a style token, never altered text. Upstream wording quirks
are kept until amended here; deviations require a spec amendment, not silent
cleanup.

Shape contract: single-item asks use `<Prompt>? `; multi-item asks render the
item list, a blank line, then the plural form `<Prompt> %d <noun>s? ` —
declining aborts the whole batch; file operations wrap as `<Verb> "<file>"? ` /
`<Verb> %d files? `; symbol-generated prompts capitalize and de-hyphenate the
action symbol (`Abort merge? `, `Kill process? `, `Stage all changes? `);
lettered gates keep the `[o]urs/[b]ase/[t]heirs` bracket style;
selection-as-confirmation prompts (branch/tag/stash delete, resets) accept the
preselected default as the yes.

Gating: the action-symbol registry is ported as user config mirroring
`magit-no-confirm` — default skip-set is exactly `(set-and-push)`; the
slow-confirm list mirrors `magit-slow-confirm`, default `(drop-stashes)` ⇒
typed `yes`/`no` instead of single-key y/n. Raw y/n guard clauses and lettered
gates bypass suppression entirely (never suppressible). Two-tier UX holds
everywhere: single-key y/n unless slow-confirm-listed.

Examples: `Discard hunk? ` · `Discard %d hunks from %s? ` · `Delete branch`
(selection) · `Drop stash` (typed yes/no) · `Keep side:
[o]urs/[b]ase/[t]heirs`.

### `[MAP:transient]` — Popup levels, predicates & merged pull/fetch

Spec surface equals what a default user can see: every suffix visible at the
default prefix level (4) plus every dynamic predicate gate that flips groups —
merge/rebase/cherry-pick/am/bisect in-progress states, current-branch/
current-remote presence, configure-scope gating, and the merged pull+fetch
groups. Levels 5–7 "expert" suffixes and level-0 never-shown entries (~20 across
all popups; enumerated per popup in
`.scratch/magit-kickoff/research/transient-levels.md`) are omitted from v1
pick-lists and documented as future extensions. `:incompatible` declarations —
pull (`--ff-only` vs any `--rebase=*`), merge (`--ff-only` vs `--no-ff`),
cherry-pick (`--ff` vs `-x`), log (`--merges` vs `--no-merges`), patch
(`--subject-prefix=` vs `--rfc`) — become pick-list mutual exclusion.

Pull/fetch ship split by default (upstream default: `f`=fetch, `F`=pull,
`magit-pull-or-fetch` = nil). The opt-in merge flag reproduces the researched
merged layout on one popup: fetch groups appended via predicate gates (`f` all
remotes, `F` remotes-and-prune, `o` branch, `s` refspec, `m` modules
sub-prefix), no key clashes, argument pools independent — pull args never leak
into fetch actions. Not transients at all: apply-family commands act directly on
the section at point (`a`/`v`/`k` in mode buffers).

### `[MAP:mouse]` — Mouse support

None, by design: keyboard-first product stance. Mouse Support rows are
`n/a-emacs` with a keyboard-first note. Dependency-free SGR mouse parsing remains a
possible later addition; nothing currently depends on it.

### `[MAP:wip]` — Wip-mode snapshot triggers

Emacs save-hook triggers have no analog (no resident editor → no save events) and
are dropped. Substitute trigger set: snapshot **before** destructive ops
(discard/reverse/reset-hard/unstage-all family), **after** apply/stage-family ops,
and explicitly via `z r`. The `safe-with-wip` confirmation symbol is omitted
(vestigial in 4.7.0 lisp).

### `[MAP:views]` — Views model (buffers & windows)

Named views replace buffers on a single screen. One unlocked view per mode+repo;
a locked view carries its value in its title. `q` pops to the previous view (status
hub sits at the bottom of the stack); C-u q closes the view; C-u C-u q closes all
views of the repo. Display policy fixed to the "traditional" shape: a new view takes
over the screen, the prior one returns on bury; window-config save/restore becomes
the view stack itself. Cross-pane behaviors degrade: SPC on a log commit *opens* the
revision view instead of scrolling a hidden pane (deliberate divergence, noted per row).

### `[MAP:clipboard]` — Copy commands (kill-ring)

C-w/M-w copy targets the system clipboard via OSC52 escape sequence (default on,
config toggle available; tmux needs passthrough). The revision stack survives
internally where commands consume it. Kill-ring-only conveniences (commit-message
ring, `C-c C-w` revision insert) are `n/a-emacs`.

### `[MAP:gui-tools]` — GUI tool spawn (`! k/a/b/g/m`)

Kept: suspend TUI, spawn process with inherited stdio, resume on exit. Rows note
that GUI availability (gitk/git gui/mergetool) is an environment precondition;
mergetool is required regardless by `[MAP:ediff]`.

### `[MAP:trash]` — Deletion target

Unlink (plain delete) is default-on; freedesktop Trash support sits behind a config
knob for parity users. The configured Trash target is honored while preserving
the port's default. This remains a deliberate divergence from magit's
trash-by-default (`magit-delete-by-moving-to-trash` = t).

## Point rulings

One-off rulings that are not categories:

- Commit-message ring, pseudo-header inserters, style-convention nagging: `n/a-emacs`.
- `trace-definition` (symbol at point needs a language engine): `n/a-emacs`;
  `edit-hunk-commit` rides the existing interactive-rebase machinery (implemented).
- `request-pull`: capture `git request-pull` output into the viewer; email
  composition dropped.
- Git-hook→emacsclient bridge (`magit-run-hooks-from-githooks`): dropped; the
  post-run refresh already covers its observable need.
- Auto-revert/auto-save of visited files: `n/a-emacs`; manual `g` refresh remains.
- `describe-section-briefly` (`H`): kept as a dev aid.
- Repository List sort: a key cycles the sort column.
- `magit-switch-to-repository-buffer`: no global binding upstream; tsmagit
  exposes display-repository-buffer via dispatch entry + key `J`, matching the
  4.7.0 mode map (`"J"` → magit-display-repository-buffer) — `G` keeps
  refresh-all there too (amended by the M5 execution rulings,
  issue 16 addendum #2).
