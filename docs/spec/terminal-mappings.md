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
natively (keeping the `.ORIG`-backup parity); `E t` suspends and runs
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
(`magit-process-log-max` parity), output expandable per entry; `k` interrupts,
second press kills. A footer bar carries the running/error indicator (mode-line
analog): removed on success, persists in error style until next refresh, hint points
at `$`; both hints suppressible. Post-run auto-refresh preserved; "Running git …"
line streams while async ops run, and normal completion echoes a
"<command> finished"-style line (magit's undocumented sentinel behavior,
adopted). Network operations inherit stdio so git's own
credential prompts work natively. Magit's sync-vs-async UX contract is adopted as
**normative**: staging-like operations block until refresh (point-repositioning
parity); network operations stream without blocking.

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
knob for parity users. Deliberate divergence from magit's trash-by-default
(`magit-delete-by-moving-to-trash` = t), noted per affected row.

## Point rulings

One-off rulings that are not categories:

- Commit-message ring, pseudo-header inserters, style-convention nagging: `n/a-emacs`.
- `trace-definition` (symbol at point needs a language engine): `n/a-emacs`;
  `edit-hunk-commit` rides the existing interactive-rebase machinery (row `partial`).
- `request-pull`: capture `git request-pull` output into the viewer; email
  composition dropped.
- Git-hook→emacsclient bridge (`magit-run-hooks-from-githooks`): dropped; the
  post-run refresh already covers its observable need.
- Auto-revert/auto-save of visited files: `n/a-emacs`; manual `g` refresh remains.
- `describe-section-briefly` (`H`): kept as a dev aid.
- Repository List sort: a key cycles the sort column.
- `magit-switch-to-repository-buffer`: exposed via dispatch / `G`, no global binding.
