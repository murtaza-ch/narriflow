# Ticket 34 review, round 4

Reviewed the current files and their `git diff` against AGENTS.md, ticket 34 including its Comments, the measured OpusClip behavior, and reviews 16–18. Applied the orchestrator's millisecond-grid decision: sub-millisecond looks that cannot be represented are accepted, as are the strict schema and the SQL reset of the old dev document. No source files were changed.

## Findings

No actionable findings.

## Rounding and validation

- `background-menu-model.ts` tests editability using the same rounded range that `buildRecords` stores. Every emitted range therefore spans at least one millisecond and meets `sceneBackgroundSchema`'s duration requirement. Set, Apply, Reset and the button predicates exclude uneditable scenes.
- Rounding preserves editable scenes' midpoint ownership. For grid step h, let A and B be the rounded endpoints, with B − A ≥ h. The raw endpoints lie in rounding cells around A and B; their midpoint is at least A and strictly below B. This also covers raw ranges shorter than h that straddle a rounding boundary and remain editable. For ordered, disjoint scene ranges, monotonic rounding gives the previous rounded end ≤ the next rounded start. A record consequently cannot cover a neighbouring editable scene's midpoint.
- Two touching scenes round their common endpoint identically. Equal looks merge into one run; different looks retain touching, nonoverlapping records. Distinct disjoint editable ranges cannot acquire the same rounded start, so retaining an existing id by run start does not duplicate it. Other ratios retain their original records.
- Read-only checks exercised 3,000 deterministic randomized tracks, including short and off-grid scenes, with 20,310 individual edits followed by Apply and Reset. Every returned background passed schema validation, every changed editable scene read back its requested look, and untargeted editable scenes retained theirs. Five explicit equal-look joins around half-millisecond boundaries merged into one valid 0–6 record.

## Rebasing and earlier findings

- Reproduced review 18's actual evidence/plan/track case at 0–2, 2–2.0004 and 2.0004–6. The middle scene is uneditable and a direct write returns `null`. Editing its neighbour writes 2–6; cutting source 4–5 rebases that record exactly to 2–5, and the surviving neighbour still renders its pink fill.
- The new one-millisecond unrelated-cut regression passes. An additional 2,000 cut/trim results matched an integer-millisecond reference exactly, including one-millisecond records and nonzero source origins. Restoring a cut between adjacent one-millisecond records preserves their half-open ownership; re-cutting restores the original records exactly.
- Earlier isolation regressions remain fixed: editing or resetting one layout after replanning preserves untargeted looks, including the real-plan 0.06-second uncovered tail. The global-cap Reset case succeeds by keeping the remaining shared look in one run. No-ops return `null` before the count check. Apply, Reset, ratio isolation, inserted-scene exclusion, slider coalescing and undo/redo tests pass.

## Verification

390 tests passed, zero failed, across 11 targeted files: editor-document, scene-layout and studio-edits validators; scene-layout plan and composition; Background model, real-plan, panel and history; layout-menu model; and Studio editing session. The read-only checks described above passed, as did the focused `git diff --check`. No PostgreSQL gates or heavy suites were run.

Verdict: correct and valid
