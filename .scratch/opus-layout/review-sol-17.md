# Ticket 34 re-review

Reviewed the current working-tree implementation against ticket 34, the measured OpusClip behavior, review-sol-16, AGENTS.md, and the supplied original and fix-round diffs. The current files take precedence over the snapshots. Strict background decoding and the planned dev-document reset are accepted decisions and are not findings. Only this report was written.

## Findings

1. **P2: Re-keying still erases an untargeted short scene's inherited look.** [background-menu-model.ts:103](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/layout/background-menu-model.ts:103), through the editable-only filter at [background-menu-model.ts:68](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/layout/background-menu-model.ts:68).

   Concrete reproduction with the real composition plan and `layoutTrackScenes`: start with a pink, Padding 4 look on the whole six-second clip. Evidence covers 0 to 5.94 with two subjects, giving a Split scene followed by an uncovered Fill tail at 5.94 to 6. Both initially render the inherited pink look. Change Corner on Split to 30. Normalization reconstructs only Split and drops the wider record, so the untargeted Fill tail loses its pink background and padding. Its background layer disappears entirely in the resulting plan. This also happens when resetting Split, despite Fill being another layout.

   Disabling controls below 0.075 seconds fixes the earlier silent-write problem, but it does not justify changing those scenes during an unrelated edit. The plan still resolves their inherited look through `backgroundLookAt`; meanwhile `sceneLook` reports the default before the edit, so the menu also disagrees with the rendered scene. I do not accept the implementer's stated limitation as satisfying scene isolation. Preserve inherited looks for these source scenes when rewriting records, while keeping unsupported direct edits disabled. Add a regression using the actual projected short gap and compare its rendered look before and after editing another layout.

2. **P2: Expanding unrelated records can block Reset, and the limit check incorrectly rejects no-ops.** [background-menu-model.ts:132](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/layout/background-menu-model.ts:132).

   Concrete reproduction: a twelve-second clip has one non-default 9:16 record covering 0 to 12 and 127 non-default 16:9 records partitioning that same clip. All ranges are within the clip, every duration exceeds 0.075 seconds, and the document and background schemas accept the state. After replanning, the current 9:16 track has Fill at 0 to 4, Split at 4 to 8 and Fit at 8 to 12. Reset on Fill is enabled, but returns `"limit"`: normalization expands the current ratio to three records, Reset removes one, and the remaining two plus the other ratio's 127 exceed 128. The reset is representable within the cap by preserving the shared untargeted look with one record covering 4 to 12. The user instead receives the instruction to reset scenes while that Reset operation is itself refused.

   In the same valid state, `setSceneLook` with `{ cornerPct: 0 }`, its existing value, also returns `"limit"` instead of `null`. The no-op comparison runs after the limit rejection, contradicting the promised no-op behavior. Detect unchanged looks before rejecting on count, and avoid forcing unrelated shared looks into enough individual records to prevent a count-reducing Reset. Cover a replanned shared record at the global cap, including records from another ratio.

## Verification

332 tests passed, zero failed, across nine targeted files: validators editor-document, scene-layout and studio-edits; scene-layout composition; Background model, panel and history; Studio editing session; and layout-menu model. No PostgreSQL gates or heavy suites were run.

Read-only `bun -e` reproductions additionally confirmed:

- The original six-second cut and trim scenarios now keep B's pink look on B and leave C at the default. The targeted suite covers restore, full removal, sliver removal and ratio preservation.
- The original evidence-arrival scenario now preserves ordinary untargeted Split and Fit looks when editing or resetting Fill. Existing Apply regressions pass as well.
- The projected 0.06-second uncovered tail is now uneditable, direct writes return `null`, and its Apply and Reset buttons are disabled. The inherited-look regression described above remains.
- Re-keying a wider record on the first slider update, then updating again, keeps the new record ids stable. One Undo restores the original wider record, and Redo restores the final re-keyed look. The added history tests also pass for Apply, Reset and gesture separation.
- Other ratios retain their record values and ids. Ordinary no-ops leave the document unchanged. The cap reproduction above exercises the exception.

Layout pins and backgrounds use the same range-rebase helper without mixing their record arrays. Background normalization does not write layout state. Inserted/tracking slices sharing a source-scene range are deduplicated, and ordinary record updates retain their ids; I found no additional coalescing or pin-interaction blocker.

Verdict: changes required
