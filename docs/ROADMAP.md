# tsmagit implementation roadmap

Chapter-order milestone backlog derived from the signed-off parity spec
(`docs/spec/PARITY.md`, protocol v1, signed off 2026-08-23). Ruled in kickoff
ticket [Define the development-ordering milestone backlog]
(`.scratch/magit-kickoff/issues/02-grill-dev-ordering-backlog.md`).

Each milestone names the spec rows it closes, the foundational machinery it
builds first, and the **tracer bullet** a code session starts with. Sign-off row
counts: 3 implemented / 60 partial / 34 missing / 12 n-a-emacs across 109 rows;
all 94 actionable rows are targeted (see [Acceptance bar](#acceptance-bar)).

## M0 · Legacy generation removal

No spec rows close. Delete `src/ui/app.ts` plus its exclusive subtree
(`src/ui/buffer.ts`, `src/ui/io.ts`, `src/ui/menu.ts`, `src/views/statusView.ts`,
`src/commands/gitCommands.ts`); strip `src/cli.ts` to the app-independent
`init`/`clone` subcommands; drop `package.json` `scripts.start`.
Ruling: `.scratch/magit-kickoff/issues/01-grill-legacy-app-fate.md`.

Tracer: **`bin/tsmagit.js` is the sole entry point and the full test suite is green.**

## M1 · Interface concepts (`interface-concepts.md`, 24 rows: 17 partial, 7 missing)

Rows: Modes and Buffers · Switching Buffers · Quitting Windows · Automatic
Refreshing · Sections · Section Movement · Section Visibility · Section Hooks ·
Transient Commands · Transient Arguments and Buffer Variables · Action
Confirmation · Completion and Confirmation · Running Git · Viewing Git Output ·
Running Git Manually · Git Executable · Global Git Arguments · Naming Buffers ·
Section Types and Values · Section Options · The Selection · The hunk-internal
region · Additional Completion Options · Git Process Status.

Machinery first: section type-keymap and region/selection model; named views
([MAP:views]); transient level/predicate/incompatible semantics including the
merged `magit-pull-or-fetch` popup (`.scratch/magit-kickoff/research/transient-levels.md`);
confirmation framework and prompt wordings
(`.scratch/magit-kickoff/research/prompt-wordings.md`); process log
([MAP:process], `.scratch/magit-kickoff/research/process-buffer.md`);
completion pick lists ([MAP:completion]).

Tracer: **`$` process-log view end-to-end** — process sections, view stack,
footer indicator, async runner streaming output inline.

## M2 · Inspecting (`inspecting.md`, 27 rows: 15 partial, 12 missing)

Rows: Status Buffer · Status Sections · Status File List Sections · Status Log
Sections · Status Header Sections · Logging · Log Buffer · Reflog · Diffing ·
Refreshing Diffs · Revision Buffer · References Buffer · Bisecting · Visiting
Files/Blobs from a Diff · Cloning Repository · Status Module Sections · Status
Options · Repository List · Refreshing Logs · Log Margin · Select from Log ·
Cherries · Commands Available in Diffs · Diff Options · References Sections ·
General-Purpose Visit Commands · Blaming.

Tracer: **references buffer (`Y`) end-to-end** — refs sections over the existing
dispatch menus.

## M3 · Manipulating (`manipulating.md`, 18 rows: 17 partial, 1 missing)

Rows: Staging and Unstaging · Applying · Committing · Initiating a Commit ·
Editing Commit Messages · The Two Remotes · Branch Commands · Branch Git
Variables · Merging · Resolving Conflicts · Rebasing · Editing Rebase Sequences ·
Info About In-Progress Rebase · Cherry Picking · Reverting · Resetting ·
Stashing · Auxiliary Branch Commands.

Tracer: **full commit flow including `$EDITOR` suspend/resume** ([MAP:editor]).

## M4 · Transferring (`transferring.md`, 6 rows: 3 partial, 3 missing)

Rows: Remote Commands · Fetching · Pulling · Remote Git Variables · Plain
Patches · Maildir Patches.

Tracer: **fetch + pull through the merged popup against a local remote fixture.**

## M5 · Miscellaneous (`miscellaneous.md`, 13 rows: 3 partial, 10 missing)

Rows: Tagging · Notes · Worktree · Listing Submodules · Submodule Transient ·
Subtree · Sparse Checkouts · Bundle · Common Commands · Wip Modes · Wip Graph ·
Commands for Buffers Visiting Files · Minor Mode for Buffers Visiting Blobs.

Tracer: **wip snapshot taken before a destructive op, visible in `z r`** ([MAP:wip]).

## M6 · Customizing + Plumbing (`customizing.md` 2 partial; `plumbing.md` 3 partial, 1 missing)

Rows: Safety · Performance · Getting a Value from Git · Calling Git for Effect ·
Refreshing Buffers · Theming Faces.

Tracer: **safety confirmation gate driving a themed status view.**

## Definition of done (per milestone)

- Named rows flipped honestly to `implemented`/`partial`; `PARITY.md` counts kept
  in sync (REVIEW check 1 clean).
- Tests covering each closed row family.
- Tracer bullet runnable end-to-end.

## Acceptance bar

All 94 actionable rows are targeted. Row-level omissions are decided only during
execution and recorded as explicit spec amendments (counts stay honest).
Already-fixed in-row omissions: transient levels 5–7/0 entries
(`research/transient-levels.md`) and tooltip-dependent process-buffer affordances
([MAP:process]).
