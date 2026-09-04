# Plumbing — parity matrix

Manual source: magit.texi lines 10490–11571 (`@node Plumbing` … before Debugging Tools).
Every texi heading under this chapter carries a row; headings whose machinery is
Elisp-internal are `n/a-emacs`. Non-heading internals (APIs, intros) stay summarized
in the tail list below. The `!`/`$`/`k` surface documented under
Interface Concepts › Running Git stays matrixed in [interface-concepts.md](interface-concepts.md)
(ambiguity A3 ownership resolved — no duplication here). The Calling Git @section intro
(function-family naming + argument flattening) is internal-only → tail list.
Ambiguity resolutions: A1/A2/A4 by ticket 10 rulings, A3 ownership as above, A5 dev-aid
ruling (interface-concepts row), A6 adopted into `[MAP:process]`, A7 on the Theming Faces
row. Audit references are `.scratch/magit-parity/issues/01-research-audit-tsmagit-surface.md`.

| Manual ref | Section | Commands · Keys | Behavior / dwim | Status | Notes |
|------------|---------|-----------------|-----------------|--------|-------|
| Plumbing › Calling Git › Getting a Value from Git | Getting a Value from Git | M-x magit-toggle-git-debug | Value calls are synchronous, never refresh; stderr hidden by default because non-zero exits are often probes, not errors; when git-debug enabled, failed-run stderr surfaces in echo area + process buffer | implemented | Value calls remain synchronous and hidden by default; `tsmagit.git-debug` and the Run popup toggle failed-run stderr into the status echo and process log without turning probes into refreshes. |
| Plumbing › Calling Git › Calling Git for Effect | Calling Git for Effect | `M-x magit-toggle-verbose-refresh` (adjacent) | Effect runs log output to process buffer; async sentinel refreshes invoking buffer + status buffer; "Running git …" echo at start, "<command> finished" on normal completion; inhibit-refresh suppression is code-level opt-out; per-operation sync-vs-async UX contract normative per [MAP:process] | implemented | Streaming effect runs show the running footer, append output to the persistent process log, report completion/failure, and refresh the invoking view plus status; synchronous effects use the same observer/logging and refresh contract. |
| Plumbing › Refreshing Buffers | Refreshing Buffers | `g`/`G` (cross-ref interface-concepts) | Re-create buffer from scratch preserving section visibility (HIDE args apply only on first insert); refresh args drive displayed state (`+`/`-` context, `D - -` filters mutate then re-render); window-config saved on display and restored on bury | implemented | Refresh rebuilds persistent views from their stored kind/args, preserves section visibility by structural identity, keeps transient buffer settings, and switches git context for foreign repository views; the view stack supplies the terminal window-config equivalent. |
| Plumbing › Conventions › Theming Faces | Theming Faces | — | Face conventions as guidance for theme authors: blue=local branch, green=remote, goldenrod=tag, current-branch box; highlight vs region vs hunk-heading backgrounds distinguishable; bold headings only with children | implemented | `src/ui/faces.ts` maps semantic Magit faces—including local/remote/tag/current branch, region, hunk, whitespace, diff indicators and process outcomes—to ANSI styles used by the renderer. |
| Plumbing › Section Plumbing | Section Plumbing | — (Elisp API) | Section-authoring infrastructure the washers and custom sections are built on: insert sections, query the section at point / region selection, match sections programmatically; no user-facing behavior of its own | n/a-emacs | Elisp section API; tsmagit's renderer builds its own section tree internally (src/ui/). |
| Plumbing › Section Plumbing › Creating Sections | Creating Sections | — (`magit-insert-section`) | Insert a section at point: TYPE symbol drives type-dispatched commands + keymaps, VALUE is what acting commands consume, HIDE collapses on first insert only, visibility inherited across refreshes | n/a-emacs | Authoring macro behind behaviors already specified per-view (HIDE semantics live in the Refreshing Buffers row); renderer constructs sections natively. |
| Plumbing › Section Plumbing › Section Selection | Section Selection | — (`magit-current-section`, `magit-region-sections`/`-values`) | Return the section at point or a valid region selection (region spanning sibling headings), optionally CONDITION-matched; invalid selection ⇒ commands fall back to the section at point | n/a-emacs | The observable selection contract is specified by the Interface Concepts › Completion, Confirmation and the Selection rows. |
| Plumbing › Section Plumbing › Matching Sections | Matching Sections | M-x `magit-describe-section-briefly`; `magit-section-ident`/`magit-get-section`/`magit-section-match` API | Dev aid describing the section at point; ident/get-section round-trip and class-based CONDITION matching are programmatic machinery | n/a-emacs | `describe-section-briefly` kept as dev aid per terminal-mappings point ruling (matrixed in interface-concepts.md, ambiguity A5); matching APIs internal. |

## Internal-only tail (n/a-emacs)

Not matrix rows per charter — machinery whose observable effects live in the rows above or other chapters:

- Calling Git @section intro: function-family prefixes + argument flattening convention.
- Elisp value/effect call APIs (`magit-git-*`, `magit-call-git`, `magit-run-git*`, `magit-git-wash`).
- Process plumbing (`magit-start-git/-process`, sentinels/filters wiring, `magit-process-raise-error`).
- Editor export machinery (`with-editor`, env handoff behind [MAP:editor]).
- Section Plumbing machinery beyond the matrixed headings: `magit-section-map`/text-property keymap wiring, struct internals.
- `magit-diff-type` / `magit-diff-scope` classification feeding apply commands.
- Buffer-refresh framework internals (`magit-mode-setup`, refresh-function/args plumbing).
- Face definitions themselves (see Theming Faces row for the conventions contract).
