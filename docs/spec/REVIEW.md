# Spec review & sign-off flow

How `docs/spec/` reaches and keeps its **reviewed** status. Final sessions follow
this mechanically before declaring parity-spec work done.

## Sign-off protocol (run once over the full spec)

An agent runs all checks and presents the output plus a sample for human sign-off.
Zero tolerance on checks 1–4: any failure must be fixed and the protocol re-run.

1. **Count verification** — status counts per file match PARITY.md:

   ```bash
   for f in interface-concepts inspecting manipulating transferring miscellaneous customizing plumbing; do
     echo "== $f"
     for s in implemented partial missing n/a-emacs; do
       printf "%s: %s\n" "$s" "$(rg -c "\| $s \|" docs/spec/$f.md || echo 0)"
     done
   done
   ```

2. **Heading coverage** — every row's `Manual ref` greps verbatim against the texi,
   and every in-scope texi heading has a row:

   ```bash
   # each Manual ref path segment exists as an @section/@subsection heading:
   rg -F '<heading text>' _refs/magit/docs/magit.texi
   # no in-scope heading left unmatrixed: diff heading list vs row list per chapter
   ```

3. **Template conformance** — all rows carry the TEMPLATE.md column layout
   (`Manual ref | Section | Commands · Keys | Behavior / dwim | Status | Notes`).

4. **Ruling references** — every `[MAP:*]` tag cites a ruling defined in
   `docs/spec/terminal-mappings.md`.

5. **Human sample** — present ~10 randomly chosen rows side by side with their
   texi source excerpts for the reviewer to spot-check judgment calls.

## Recording sign-off

On approval:

- Add one line under the `## Chapters` table in `docs/spec/PARITY.md`:
  `Review: signed off <YYYY-MM-DD>, protocol v1`.
- Append a one-line context pointer to the map's Decisions-so-far
  (`.scratch/magit-parity/map.md`).

No per-file headers: the index carries the status for all chapters.

## Re-review after later rulings

A later ruling (e.g. transient-levels fog resolving) that changes already-written
rows does **not** drop the spec out of reviewed status. Re-run protocol steps 1–4
and present the changed rows' diffs; no fresh human sample unless rows change
status verdicts (`implemented/partial/missing/n-a-emacs`). Record nothing extra —
the change lands as a normal commit.
