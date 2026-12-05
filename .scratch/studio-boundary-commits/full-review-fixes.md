# Fixes for Sol's whole-change review (2026-12-05)

Source: `sol-full-review.md`, which reviewed commit 015334264 and returned "changes required" with six findings. The owner asked us to fix every gap.

Owner rule: no guesses. Verify each file:line before you change it. Write each test first and confirm it fails on the current code.

Paths:
- `S/` = `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`
- `P/` = `apps/web/app/(app)/projects/[projectId]/`

Keep these session invariants. All six earlier review rounds signed off on them.
- There is exactly one regular `cloud.save`, and it lives in `startCloudCheckpoint`.
- That save runs only behind `cloudCommitOwedVersion !== null`.
- Boundaries call `wakeCloudCheckpoint()`.
- Recovery calls `resumeCloudCheckpoint()`, which never advances the owed version.
- `payOwedCommit` clears the owed version.
- The degraded-draft timer is the only timed exception.

## 1. [P2] Undo of a trim while its save is in flight strands the restored window

Repro, from the review:
1. Cloud is at window 10–40.
2. Trim to 12–38, and leave the PUT in flight.
3. Undo back to 10–40. `markCloudDirty` equal branch settles current and clears the obligation.
4. The late acknowledgement installs 12–38 as the cloud. The working document (10–40) is pending, nothing is owed, and the preview stays on the source.

Fix: in `handleCloudOutcome` "saved", in the not-current branch, after the cloud document is updated, call `commitWindowChange()`. It already wakes only when the working window fingerprint differs from the cloud's, so this owes a commit only when the save left the cloud on a window the person has since moved away from. That is boundary 4, not a new trigger.

Test: the repro above. Expect a second save carrying 10–40, after which the cloud is current. An ordinary edit (not a window change) made during an in-flight save must still give 0 extra saves; an existing test covers that and must stay green.

## 2 + 3. Unsaved Studio edits in one tab must block server reads elsewhere

**2 [P2]: Studio reader tab.** When the reader cannot read the Device Draft, the barrier fails open: storage is absent (`S/studio-editing-session.ts` ~1398) or the read throws (~1401). A degraded writer's in-memory edits then pass. The degraded timer bounds when a save is *requested*, not when it succeeds.

**3 [P2]: project page in another tab.** Duplicate and title ideas (`P/clip-row.tsx` ~844 mounts `ClipActionsMenu` without `beforeServerRead`), Render and Render/share (`P/clip-row.tsx` ~406, ~498) and Generate dub (`P/dubbing-panel.tsx` ~264) all read the saved document. They have no draft check, so edits in a Studio tab are silently missed. Before this change, autosave bounded that window at ≤5 s; now it is unbounded.

Fix: one shared helper, used by both. Suggested home is a small module in `S/`, for example `studio-pending-elsewhere.ts`, next to `local-editor-draft.ts`. Pick the location that respects existing import boundaries.

`pendingStudioEdits({ userId, projectId, clipId })` returns `"unsaved" | "unknown" | null`:
- `"unsaved"`: a stored Device Draft exists for this user, project and clip whose `document` differs from its `baseDocument` (`editorDocumentsEqual`). Those edits are unsaved on this device and would be recovered on open.
  - Verify that the Studio rewrites or removes the draft when edits are undone back to the cloud version. If an undone draft can linger with `document !== baseDocument` while the Studio is clean, fix that, or compare against what is actually saved, and prove it with a test.
- `"unknown"`: the draft store cannot be read, and a live write lease for this clip exists in localStorage (`readEditorLease` with `editorLeaseKey`, `expiresAt > now`). Another tab is editing, and we cannot tell whether it is clean.
- `null` otherwise. This includes: localStorage unreadable as well, no live lease, or no draft. In those cases there is nothing we can establish, so allow the action. Do not block every project-page action for people whose storage is blocked.

Where to use it:
- **Studio reader barrier** (`waitForCloudCurrent` for a clean reader). It already handles `"unsaved"`. Add `"unknown"`: return `cloud-blocked` with a new reason, `editing-in-another-tab`, and the copy "This clip is being edited in another tab. Take over here, or save there first." Map that copy wherever `unsaved-in-another-tab` is mapped. Keep the session's dependency injection: the session reads drafts through `dependencies.drafts`, so the lease check needs an injected seam the tests can control. Do not reach into `window` from the session.
- **Project page**:
  - Before Duplicate and title ideas, give `ClipActionsMenu` a `beforeServerRead` in `clip-row.tsx`.
  - Also guard Render, Render/share/Export and Generate dub.
  - On `"unsaved"`, show "This clip has unsaved edits in the Studio. Open it and save, then try again." On `"unknown"`, show the editing-in-another-tab copy.
  - Use each surface's existing error/toast pattern, and do not start the request.
  - The user id comes from whatever the project page already uses for Clerk identity. Find it; do not invent one.
- **Out of scope (record only):** campaign, brand and style apply. Those operations write, and the Studio's later commit converges with them through revision conflict and merge.

Tests:
- The helper, for each outcome, using an injected draft loader and storage.
- The reader barrier with an unreadable draft plus a live lease, which must block.
- A reader with an unreadable draft and no lease, which must prepare.
- One project-page action test if the folder has a test style for it; otherwise test the helper, and list the wiring as covered by typecheck and code reading.

## 4. [P2] In-app leave loses edits when there is no Device Draft and the save cannot complete

Repro: draft storage unavailable, offline, edit, then Back to project. The edit is lost and no warning is shown. `S/studio-leave.ts` skips or times out the checkpoint, `S/studio-shell.tsx` ~1903 pushes the route anyway, the close reason is `navigation` (neither a keepalive nor a waited checkpoint), and the degraded timer is cleared.

This gap predates the change, but fix it.

Fix: in `leaveStudio`, after the checkpoint attempt, if the session is still dirty and the device durability is degraded (no draft holds the edits), do not navigate. Show a confirm dialog in the existing Studio dialog style (see `S/reset-confirm-dialog.tsx`):
- Title: "Your edits aren't saved yet"
- Body: "This browser can't keep a recovery copy, and Narriflow couldn't reach the cloud. Stay to keep editing while it retries, or leave and lose these edits."
- Actions: Stay (default) and "Leave without saving".

Keep the existing fast leave unchanged whenever a Device Draft is durable or the cloud is current.

Test the decision logic as a pure function or helper, in the test style of the existing leave tests.

## 5. [P3] Header claims edits are kept when they exist only in memory

- `S/top-bar.tsx` ~149 shows "Saved offline" for a degraded, offline, dirty session.
- The new "Kept on this device…" tooltip (~153) is shown even when there is no Device Draft.

Fix: pass device durability into `SaveIndicator`. When degraded and dirty:
- Offline: label "Not saved", danger tone, tooltip "Not saved anywhere yet. Keep this tab open until you're back online."
- Online pending: keep "Unsaved changes" and Save, with the tooltip "Not saved anywhere yet. Narriflow saves to the cloud every few seconds; keep this tab open."

Healthy-draft wording is unchanged. Extend `S/save-indicator.test.tsx`.

## 6. [P3] Cmd/Ctrl-S in a caption row seeks the playhead to the row start

`commitFocusedField` restores focus. The caption `RowTextField.onFocus` then calls `beginEdit`, which calls `seek(row.startSec)` (`S/transcript/caption-rows.tsx` ~73).

Fix: restoring focus after a save must not seek. Smallest correct option: `S/studio-shortcut-target.ts` exposes a "restoring focus" flag set only around its `focus()` call. The caption row's `beginEdit` skips the seek while the flag is set. Alternatives are fine if they are smaller.

Test: a restore-focus call does not invoke seek, and a normal focus still seeks.

## Docs

- `audit.md`: append section 6, "Whole-change review fixes", with the outcome of each finding.
- `docs/runbooks/studio-editing-session.md`: add checks for the project-page block and the degraded leave dialog.
- `docs/adr/0002-studio-editing-session.md`: one sentence on cross-tab protection (project page and reader check the Device Draft and lease).

## Verification (paste the results)

From `apps/web`:
- `bun test "app/(app)/projects/[projectId]"`

From the repo root:
- `bun run typecheck`
- `bunx biome check <changed files>`
- `bun run check:web-split`

Do not run PostgreSQL gates, `next build`, or heavy suites. Do not commit. Peers share this checkout, so touch only the files this work needs. List every changed file.
