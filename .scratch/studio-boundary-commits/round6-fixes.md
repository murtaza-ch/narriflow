# Round 6 fixes: Sol re-review 5 and Fable's round-5 notes (2026-12-06)

Sources:
- `sol-full-review-5.md`: three reproduced P2s, "changes required".
- Fable's round-5 review: "ship", with these non-blocking notes:
  - `removeObsoleteDeviceDraft` can declare the draft durable while the cloud baseline moves.
  - The storage probe is duplicated.
  - The copy shown to a degraded owner is wrong.

Owner rules:
- No guesses. Verify each file:line before changing it.
- For each finding, write the test first and confirm it fails on the current code. Sol's report gives a repro for each finding; turn it into the test.

`S/` = `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`.

Invariants (unchanged):
- There is exactly one regular `cloud.save`, inside `startCloudCheckpoint`, behind `cloudCommitOwedVersion !== null`.
- Boundaries use `wakeCloudCheckpoint`. Recovery uses `resumeCloudCheckpoint`.
- The degraded-draft timer is the only timed exception.
- No new cloud writes.
- A normal browser (working Web Locks, writable storage) with no Studio open sends nothing and waits for nothing.

## 1. One clip-specific storage probe, shared by both sides (Sol 1, Fable "probe duplicated")

Today:
- The coordinator probes `${signalKey}:probe` = "1" (`S/studio-editing-session-browser.ts` `openEventTransports`, ~268).
- `browserEditorPresence` probes a short generic key (`S/studio-pending-elsewhere.ts` ~69).

Under quota pressure the short write can succeed while the coordinator's write fails.

Fix:
- Export one function that both sides call. For example, `canWriteEditorStorage(storage, projectId, clipId): boolean` in the module that owns the editor lease/signal keys. Put it wherever the signal key is defined; read the code to find it.
- It runs exactly the coordinator's set/remove, with the same key and the same value.
- The coordinator uses it in `openEventTransports`.
- Presence evaluates it per clip, so a batch does one synchronous probe per clip. That cost is trivial, and the probe is still not a network call.
- `EditorPresenceEnvironment` then carries `storage` (for reads) and a per-clip writability check rather than a single boolean. Pick the smallest shape that type-checks.

Tests:
- Sol's fixed-headroom model: capacity 64 chars, where writes exceeding the headroom throw. The coordinator goes `degraded`. Presence must be `undetectable`, and the dirty writer is asked and blocks.
- Keep the round-5 tests: three uniform-failure cases, plus "working storage → absent, nothing broadcast".

## 2. Barriers checking another tab stay cancellable (Sol 2)

`settleCloudWaiters` (`S/studio-editing-session.ts` ~1512) splices waiters, then starts `confirmNoPendingElsewhere` for non-writers. Close and terminal states can no longer reach those waiters, and the draft read is unbounded. The direct reader/degraded path in `waitForCloudCurrent` has the same gap.

Fix:
- Every barrier that is inside `confirmNoPendingElsewhere` is tracked as a handle, for example a `Set` of `{ resolve }` (or reuse `cloudWaiters` with a "confirming" flag, whichever is smaller).
- Close, or any terminal settlement, resolves every tracked handle at once with the terminal result.
- A check that completes late finds its handle gone and does nothing.
- Each barrier resolves exactly once.

Tests, for both checkpoint and prepare:
- Settled-waiter path: Sol's repro. Hold the draft read, then pagehide close. The barrier must resolve `cloud-blocked / closed` before the read is released. Releasing the read later changes nothing, and nothing resolves twice.
- Direct path: a clean reader barrier with a held probe, then close. It resolves `closed` at once.

## 3. One draft-removal rule (Sol 3 pre-existing, Fable should-fix 1)

There are two removal paths:
- the removal branch in `checkpointDeviceDraft` (~3504, identity-guarded since round 5);
- `removeObsoleteDeviceDraft` (~3430), which the ack calls (~1680) and which marks the draft durable unconditionally.

Fable also showed that the identity guard alone is not enough. If an ack marks the cloud dirty (the baseline moved) while the removal awaits, the same document object passes the identity check.

Fix:
- Use one rule in both places, ideally one shared helper. After `drafts.remove` resolves, mark `durable / protectsNavigation false` only when all of these hold:
  - this tab still owns the generation;
  - `this.unified.doc.present` is the document that authorized the removal;
  - that document still equals `this.cloudDocument`, or equivalently `!this.projection.cloud.dirty`. Choose whichever is exact, and say why.
- Otherwise leave durability untouched: a queued draft write, or the next checkpoint, will set it.
- Keep the stale-outcome handling (relinquish / loseOwnership) as it is.

Tests:
- Sol's ack repro, using the real lifecycle `beforeunload`. Protection must stay on while the newer write is held, and become durable after it lands.
- Fable's scenario:
  1. Edit.
  2. Start Save.
  3. Undo back to the cloud version, so the removal starts.
  4. The ack arrives before the removal finishes.
  5. Protection must stay on until the draft write for the undone document lands.
- The existing finding-4 test from round 5 stays green.

## 4. Degraded owner copy (Fable should-fix 2)

When a degraded owner is blocked by another tab, it sees the copy "Take over here or save there" (`S/checkpoint-cloud.ts` ~6-7), but it has no Take over control. After its own save lands, Save can also toast "Save paused" (`S/studio-shell.tsx` ~1883-1890).

Fix: a blocked degraded owner gets copy without "Take over": "Another tab has unsaved changes to this clip. Save there first, then try again."
- Choose the mechanism yourself: the caller knows its ownership kind, so prefer mapping the copy at the call site over adding a new reason.
- Make `handleSave` show that copy instead of "Save paused" when this tab's own save landed but another tab blocks it.

Tests: extend the existing copy and save-indicator tests in the folder's own style.

## Docs

Append "Round 6 (Sol re-review 5 + Fable notes)" to `audit.md`, with the outcome of each finding.

## Verification (paste the results)

From `apps/web`:
- `bun test "app/(app)/projects/[projectId]"`

From the repo root:
- `bun run --cwd apps/web typecheck`
- `bunx biome check <changed files>`
- `bun run check:web-split`
- `grep -c "cloud.save(" S/studio-editing-session.ts` → 1

Do not run PostgreSQL gates, `next build`, or heavy suites. Do not commit. Peers share this checkout, so touch only the files this work needs. List every changed file.
