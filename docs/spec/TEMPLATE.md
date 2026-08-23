# PARITY coverage-matrix template

Source of truth: `_refs/magit/docs/magit.texi` at **Magit 4.7.0** (`_refs/magit` @ v4.7.0-20).
Ambiguities resolve against `_refs/magit/lisp/*.el`. This file is the copy-paste skeleton
every per-chapter matrix in this directory follows; do not deviate from the column set.

## How to read

One row per manual heading (`@section` or `@subsection`). The heading's commands, key
bindings and dwim behaviors are packed into its row; the row carries exactly one status:

| Status        | Meaning                                                              |
|---------------|----------------------------------------------------------------------|
| `implemented` | tsmagit reproduces the behavior                                       |
| `partial`     | present but divergent; Notes state what works + what's absent         |
| `missing`     | absent from tsmagit; Notes give one-clause reason / what it would take |
| `n/a-emacs`   | pure Emacs machinery, excluded by scope; Notes name the coupling      |

- **Manual ref**: full heading path using exact texi heading text
  (`Chapter › Section › Subsection`) — re-check by grepping the heading text in the texi.
- **Notes**: inline only, ≈3 sentences max; include `src/...` pointers where known.
  Longer design questions graduate to a `.scratch/` ticket instead of growing here.
- Status cells are written exactly as ` implemented |` etc. so counts stay mechanically
  checkable: `rg -c '\| partial \|' <file>`.

## Skeleton

```markdown
# <Chapter> — parity matrix

Manual source: magit.texi lines <N>–<M> (`@node <Chapter>`).

| Manual ref | Section | Commands · Keys | Behavior / dwim | Status | Notes |
|------------|---------|-----------------|-----------------|--------|-------|
```

## Worked example row

```markdown
| Manipulating › Stashing | Stashing | `z z/i/w/x/P/Z/I/W/a/p/k/l/v/b/B/f` | `Z`/`I`/`W` snapshots must record index/worktree state *without* mutating it (plain `git stash push -u 'snapshot'`, then restore); tsmagit collapses all three to worktree-mutating `stash push` variants | partial | Key menu parity reached; snapshot semantics wrong — all three variants mutate the worktree (audit §6). See src/git/stash.ts. |
```
