# tsmagit

A standalone terminal port of Emacs Magit, written in TypeScript with zero runtime dependencies.

## Language

**Parity target**:
Magit 4.7.0 — the pinned upstream version whose manual is the behavioral source of truth.
_Avoid_: "latest magit", "current magit"

**Standalone port**:
A behavioral re-implementation that runs in any terminal without Emacs; behavior matches magit even where the implementation cannot.
_Avoid_: clone, fork, rewrite

**Coverage matrix**:
The per-chapter table in `docs/spec/` tracking every section of the Magit manual against tsmagit's implementation state.
_Avoid_: checklist, feature list

**Matrix row**:
One manual heading (`@section` or `@subsection`) in a coverage matrix, carrying that heading's commands, key bindings and dwim behaviors in its cells, plus exactly one row status. Its **Manual ref** is the full texi heading path (`Chapter › Section › Subsection`), the mechanical link back into the pinned manual.
_Avoid_: one-row-per-command, checklist item

**Row status**:
Exactly one of `implemented`, `partial`, `missing`, `n/a-emacs` (behavior inseparable from Emacs infrastructure; excluded by scope).
_Avoid_: done/wip/todo

**Dwim**:
"Do what I mean": a command whose effect depends on the thing at point (magit's term, kept verbatim).

**Transient**:
A popup menu of prefixed commands with toggleable arguments (magit-transient's model, kept verbatim).

**View**:
The terminal stand-in for one magit buffer: a named, full-screen presentation. A mode+repo pair admits at most one unlocked view; locking pins a view to its value.
_Avoid_: buffer, pane, tab

**Editor handoff**:
Suspending the interface so an external editor can edit a file in place, its exit code deciding whether the operation proceeds or cancels.
_Avoid_: embedded editor, editor integration
