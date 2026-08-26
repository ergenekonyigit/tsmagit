# tsmagit × Magit 4.7.0 — parity specification

Behavioral source of truth: `_refs/magit/docs/magit.texi` at **Magit 4.7.0**
(`_refs/magit` @ v4.7.0-20). Ambiguities resolve against `_refs/magit/lisp/*.el`.
One coverage-matrix file per in-scope manual chapter; this page indexes them.

## How to read

Each matrix has one row per manual heading (`@section` or `@subsection`) carrying that
heading's commands, keys and dwim behaviors, with exactly one status:

| Status        | Meaning                                                              |
|---------------|----------------------------------------------------------------------|
| `implemented` | tsmagit reproduces the behavior                                       |
| `partial`     | present but divergent; Notes state what works + what's absent         |
| `missing`     | absent from tsmagit; Notes give one-clause reason / what it would take |
| `n/a-emacs`   | pure Emacs machinery, excluded by scope; Notes name the coupling      |

Counts below are hand-maintained and mechanically checkable per file:
`rg -c '\| partial \|' docs/spec/<chapter>.md`.

## Chapters

| Chapter            | File                                                        | implemented | partial | missing | n/a-emacs |
|--------------------|-------------------------------------------------------------|-------------|---------|---------|-----------|
| Interface Concepts | [interface-concepts.md](interface-concepts.md)              | 22          | 2       | 0       | 5         |
| Inspecting         | [inspecting.md](inspecting.md)                              | 17          | 11      | 0       | 1         |
| Manipulating       | [manipulating.md](manipulating.md)                          | 18          | 0       | 0       | 1         |
| Transferring       | [transferring.md](transferring.md)                          | 7           | 0       | 0       | 0         |
| Miscellaneous      | [miscellaneous.md](miscellaneous.md)                        | 11          | 0       | 0       | 2         |
| Customizing        | [customizing.md](customizing.md)                            | 1           | 2       | 0       | 1         |
| Plumbing           | [plumbing.md](plumbing.md)                                  | 0           | 3       | 1       | 4         |
| **Total**          |                                                             | **76**      | **18**  | **1**    | **14**   |

Review: signed off 2026-08-23, protocol v1

## Out of scope

- **Getting Started**: tutorial walkthrough; every normative step is already specified by a
  chapter-matrix row (ruled by [ticket 20](../../.scratch/magit-parity/issues/20-grill-getting-started-treatment.md)).
- **Introduction & Installation**: history and install docs; npm packaging exists.
- **Debugging Tools**: magit's own debug machinery, irrelevant to a port.
- **Ediff UI internals**: ediff flows are specified as `$EDITOR`-based terminal flows inside `inspecting.md`, not as ediff internals.

Row schema and template: [TEMPLATE.md](TEMPLATE.md).
How Emacs-coupled behaviors map to the terminal: [terminal-mappings.md](terminal-mappings.md)
— matrix notes cite its `[MAP:*]` tags instead of restating rules.
Review and sign-off flow: [REVIEW.md](REVIEW.md).
