# AGENTS.md

## Agent skills

### Issue tracker

Issues live as local gitignored markdown files under `.scratch/` (not tracked in the repository). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role triage label vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` at the root, ADRs in `docs/adr/`. See `docs/agents/domain.md`.

## Project

tsmagit is a standalone terminal port of Emacs Magit (TypeScript, zero runtime
dependencies). The parity target is **Magit 4.7.0**: `_refs/magit/docs/magit.texi`
is the behavioral source of truth; `_refs/magit/lisp/*.el` resolves ambiguities.
`_refs/` is gitignored and must never be imported or bundled — it is reference material only.
