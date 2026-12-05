# Ticket 34 re-review, round 3

Reviewed the current working-tree files and their `git diff` against AGENTS.md, ticket 34, the measured OpusClip behavior, reviews 16 and 17, and the round-three model decision. The strict background schema and the planned SQL reset of the old dev document are accepted decisions. Only this report was written.

## Findings

1. **P2: Rebasing still drops positive-duration background records below one millisecond, even when their footage is untouched.** [editor-document.ts:670](/Users/murtaza/Documents/dev/narriflow/packages/validators/src/editor-document.ts:670), with the remaining implicit minimum at [edit-ranges.ts:244](/Users/murtaza/Documents/dev/narriflow/packages/validators/src/edit-ranges.ts:244).

   Passing `minDurationSec: 0` does not remove the mapper's own duration restriction. `editedToSource` and `sourceToEdited` round endpoints to milliseconds, and `sourceRangeToEdited` rejects mapped ranges shorter than one millisecond before the new minimum check runs.

   Concrete reproduction through the real plan and menu model: a six-second clip has valid evidence scenes at 0–2, 2–2.0004, and 2.0004–6. The interior short scene remains a distinct projected scene. `setSceneLook` successfully gives it Color `#FF00AA` with Padding 4, producing a schema-valid record at 2–2.0004. The plan draws that pink background. Delete source 4–5, entirely outside the record. Its endpoints both round to 2, the background record is dropped, and the surviving 2–2.0004 scene now renders the default with no background layer. No footage belonging to that scene was removed.

   This violates the explicit round-three rule that background records are dropped only when their footage is gone. Preserve endpoint precision and positive surviving duration in the shared range rebase, while retaining the explicit 0.075-second minimum for layout pins. Add a regression that edits a sub-millisecond interior scene through the real plan, cuts unrelated footage, and compares its rendered look before and after. A positive sub-millisecond remainder after a cut or trim needs the same protection.

## Earlier findings

Both round-two reproductions now pass. The real-plan 0.06-second Fill tail retains its inherited pink look after Corner and Reset on Split, and it accepts edits of its own. At the global 128-record cap, Reset on Fill leaves the adjacent untargeted Split and Fit scenes in one shared record and succeeds. Unchanged set and Apply operations return `null`; a change whose minimal result exceeds the cap returns `"limit"`.

The ordinary scene-isolation failures from review 16 remain fixed. Set, Apply and Reset preserve untargeted scenes even when their looks come from a merged record spanning different layouts. Apply copies the complete look to the same effective layout; Reset restores that layout's default. Other ratios retain their values and ids during these edits.

## Verification

- 343 tests passed, zero failed, across 11 targeted files. These cover editor-document, scene-layout and studio-edits validators; scene-layout composition; Background model, real-plan, panel and history; Studio editing session; layout-menu model; and the filtered real-FFmpeg timed-background test.
- Read-only assertions using the real plan confirmed that a cut inside a merged run preserves the surviving Fill, Split and Fit looks, and restoring the cut restores the original run. Insertions at a source-scene boundary and inside Split preserve the inserted scene, deduplicate Split's source range, and keep untargeted looks and the other ratio unchanged during set and Reset.
- Run merging and splitting retain the existing id at an unchanged run start. The history suites verify Apply undo/redo, Reset undo and slider gesture coalescing. No further id or history defect was found.
- Zero-length background records are rejected by the schema. Positive records are resolved to each projected scene's look; their boundaries do not create extra composition scenes. Six additional real-FFmpeg cases used interior scenes lasting 0.01 and 0.0004 seconds with Color, Image and Blur. Every case compiled and emitted all 24 frames in passthrough mode. Frame-six pixel samples confirmed the expected pink Color and green Image fills. These sub-frame records caused no render failure in those cases; the reproduced failure occurs when rebasing their document.
- The focused `git diff --check` passed. No PostgreSQL gates or heavy suites were run.

Verdict: changes required
