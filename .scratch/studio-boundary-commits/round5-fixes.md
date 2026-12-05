# Round 5 fixes: Sol re-review 4 (2026-12-05)

Source: `sol-full-review-4.md`. Four reproduced P2s, verdict "changes required". Fable's round-4 review said "ship"; it flagged only stale comments, which are already fixed.

Owner rule: no guesses. Verify each file:line before changing it. Write every regression test first and confirm it fails on the current code. Sol's report gives a concrete repro for each finding; turn each repro into a test.

`S/` = `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`.

Invariants that must stay true:
- There is exactly one regular `cloud.save`, inside `startCloudCheckpoint`, behind `cloudCommitOwedVersion !== null`.
- Boundaries use `wakeCloudCheckpoint()`. Recovery uses `resumeCloudCheckpoint()`. `payOwedCommit` clears the debt.
- The degraded-draft timer is the only timed exception.
- Nothing in this round adds a cloud write.

## 1. Presence classification must mirror the coordinator (`S/studio-pending-elsewhere.ts`)

Fact from `S/studio-editing-session-browser.ts`:
- `openEventTransports` (~267) sets `storageAvailable` only when a localStorage `setItem` + `removeItem` probe succeeds.
- `acquire` (~170-199) chooses its mode in order:
  1. Web Locks (`writer` / `reader`).
  2. If locks are missing or throw and `storageAvailable`, a storage lease.
  3. Otherwise `degraded`, which registers nowhere.

So a degraded writer exists only when storage writes fail. A writer in Web Locks mode is visible only through a readable lock list.

Fix:
- `browserEditorPresence()` also computes `storageWritable` using the same set/remove probe. Use a probe key of its own, under the same narriflow prefix style. Keep `storage` for lease reads.
- `editorPresence(...)`:
  - `"present"` when a live lease or a held lock is found (unchanged).
  - Otherwise `"undetectable"` when `!environment.storageWritable` or when the browser has Web Locks but the snapshot could not be read (`environment.locks !== null && locks === null`).
  - Otherwise `"absent"`.
- Update the doc comments on `editorPresence` and `OtherWriterPresence` (`S/studio-pending-rule.ts`).

Cost: only browsers whose localStorage writes fail, or whose lock list throws, pay the 300 ms collect-all wait. That cost is on the safe side and applies to few people. A normal browser with no Studio open still sends nothing and waits nothing. Keep a test for this.

Tests, using the real `browserEditorPresence()` with patched globals where the file's test style allows; otherwise use environments shaped exactly like Sol's three cases:
- (a) No Web Locks, and localStorage get/set/remove all throw.
- (b) No Web Locks, `getItem` returns null, and set/remove throw.
- (c) `locks.query` returns no held locks, and storage writes fail.

Each case must give `"undetectable"`. With working storage and no writer, the result must be `"absent"`, with no broadcast sent.

## 2. A degraded owner is not exclusive (`S/studio-editing-session.ts` `waitForCloudCurrent`, ~1388)

- The clean fast path returns immediately only for `ownership.kind === "writer"`.
- `degraded` still calls `dropObsoleteDraft()`, then applies the same other-tab rule a reader uses (`pendingInAnotherTab`).
- A degraded owner whose own save just made it current must also apply the rule before reporting success. Apply the rule to any success result (`cloud-current` / `cloud-prepared`) that a non-`writer` owner gets from the waiter path.
- Do not let a tab count its own reply. Add an option to `queryLiveWriterUnsaved` (`S/studio-writer-query.ts`), such as `ignoreOwnerId`, so a status from that owner is ignored. The adapter's `probeOtherWriter` (`S/studio-editing-session-browser.ts` ~238) passes its own `ownerId` through `probeOtherWriter`. The project page passes nothing.

Tests: two sessions, as in Sol's repro.
- Initially clean degraded owner B, while degraded A is dirty and offline: B's prepare and checkpoint return `cloud-blocked` `unsaved-in-another-tab`, with 0 saves.
- Degraded owner B finishes its own save to current while A remains dirty: B's barrier is blocked.
- A degraded owner alone, clean: prepares. Its own adapter's reply does not count either way.

## 3. Revalidate after the reader's await (`S/studio-editing-session.ts` ~1395)

Before awaiting `pendingInAnotherTab()`, capture:
- `ownership.kind`
- `ownership.generation`
- `documentVersion`
- `cloudRevision`
- `projection.cloud.dirty` / `state`

After the await:
- If a terminal result applies, return it.
- If anything captured changed, return `this.waitForCloudCurrent(kind)` so the current state goes through the normal barrier. When the document is now dirty, that includes the waiter and owed-commit path.
- Only an unchanged state returns the captured success.

The same revalidation covers the degraded check from finding 2. Put it in one helper; don't duplicate it.

Tests, following Sol's repro: a deferred `probeOtherWriter`, then a take-over, then an accepted B-roll edit, then the probe resolves absent. Expect no `cloud-current` / `cloud-prepared` at revision 3. Instead the barrier waits and runs one save carrying the edit (or settles after it). Cover both checkpoint and prepare.

## 4. Draft removal must not clear navigation protection for a newer document (`S/studio-editing-session.ts` `checkpointDeviceDraft`, ~3470)

The removal branch sets `durability: durable / protectsNavigation false` unconditionally after `await drafts.remove`. Mirror the write branch (~3506): set durable only when `this.unified.doc.present === document`. Otherwise leave durability as it is, because the queued draft write for the newer document will set it.

Test: Sol's repro.
1. Clean writer; Save returns current, and a background removal starts and is held.
2. Make a B-roll edit, go offline, and advance 100 ms.
3. Complete the removal while the new write is still held.

Expect `durability.protectsNavigation === true`. If the test style allows, also expect the lifecycle `beforeunload` to still be prevented. After the held write is released, durable.

## Docs

Append "Round 5 (Sol re-review 4)" to `audit.md`, with the outcome of each finding.

## Verification (paste results)

From `apps/web`:
- `bun test "app/(app)/projects/[projectId]"`

From the repo root:
- `bun run --cwd apps/web typecheck`
- `bunx biome check <changed files>`
- `bun run check:web-split`
- `grep -c "cloud.save(" S/studio-editing-session.ts` → 1

No PostgreSQL gates, no `next build`, no heavy suites. Do not commit. Peers share this checkout, so touch only the files this work needs. List every changed file.
