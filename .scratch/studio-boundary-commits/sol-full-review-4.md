# Round 4 re-review

Reviewed the uncommitted Studio fixes on `dev`, HEAD `0153342647aa24cfb389c26502de178cb5354c60`, against `spec.md`, the three earlier whole-change reviews, both fixes packets, and `audit.md`. Source and repository tests were left untouched. No sub-agents were started.

`S` below means `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`. Line references describe the working tree read during this review.

## Findings

### 1. [P2] An accessible storage object still hides a degraded writer when its operations fail

Evidence: [studio-pending-elsewhere.ts:89](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:89), [studio-pending-elsewhere.ts:113](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:113).

`browserEditorPresence` only catches obtaining the storage object. `editorPresence` treats any non-null storage object as a usable registry, although `readEditorLease` catches `getItem` errors and returns null. The coordinator uses a different criterion: its write/remove probe must succeed at [studio-editing-session-browser.ts:267](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:267). When that fails, it grants degraded ownership without a registry entry at line 195. Thus an accessible storage object can mean `degraded` to the writer and `absent` to the guard. The guard skips BroadcastChannel entirely.

Reproduced with the actual browser coordination adapter and native BroadcastChannel in three environments:

1. No Web Locks; localStorage's `getItem`, `setItem` and `removeItem` throw.
2. No Web Locks; `getItem` returns null, but writes/removals throw.
3. `locks.request` rejects, `locks.query` returns no held locks, and storage writes fail.

All three produced the same result:

```json
{"started":{"kind":"degraded"},"direct":true,"probe":{"presence":"absent","unsaved":null},"project":{"ok":true},"reader":{"kind":"cloud-prepared","revision":3}}
```

`direct` was a separate `queryLiveWriterUnsaved` call, so the dirty answer was demonstrably available. The project check and injected Studio reader barrier used the real adapter's `probeOtherWriter`. An empty readable draft store did not block either.

Suggested fix: ask BroadcastChannel independently of an empty registry. Collect all answers whenever exclusive ownership is unproven. Merely distinguishing throwing reads is insufficient: case 2 has successful reads, and case 3 has a successful lock query. Add tests that pass `browserEditorPresence()` from these actual environments rather than injecting `{ storage: null, locks: null }`.

This leaves round-3 finding 1 partially open. Its exact storage-getter-denied case is fixed, but storage-operation failure still bypasses both barriers.

### 2. [P2] A clean degraded owner skips the check for another degraded writer

Evidence: [studio-editing-session.ts:1388](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1388).

The current fast path groups `degraded` with an exclusive `writer` and returns success without probing other tabs. Degraded coordination does not establish exclusivity. Every tab can receive degraded ownership from the adapter.

Repro using two actual sessions and browser coordination adapters, native BroadcastChannel, no Web Locks, a throwing localStorage getter, and a draft store whose reads return null but writes fail:

1. Start both sessions at revision 3. Both acquire `degraded` ownership.
2. Keep them offline. Edit B-roll in the first session and advance its 100 ms draft timer so the write fails.
3. Run the project check and both cloud barriers in the second, clean session.

```json
{"dirtyOwner":"degraded","cleanOwner":"degraded","dirtyCloud":{"state":"offline","revision":3,"dirty":true},"project":{"ok":false,"message":"This clip has unsaved edits in the Studio. Open it and save, then try again."},"prepare":{"kind":"cloud-prepared","revision":3},"checkpoint":{"kind":"cloud-current","revision":3},"saves":0}
```

The new collect-all query correctly protects the project action in this environment. The Studio fast path never invokes it, allowing Export or checkpoint consumers in the second tab to proceed with saved state that omits the first tab's edits.

Suggested fix: before returning cloud-current/prepared for degraded ownership, apply the shared other-tab rule. Do not infer exclusivity from degraded ownership. Cover both an initially clean degraded owner and one whose own save just completed while another degraded tab remains dirty.

### 3. [P2] A reader's outstanding check can return success after takeover and a new edit

Evidence: [studio-editing-session.ts:1395](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1395).

The reader captures `current` before its asynchronous writer/draft check. After the check it validates only `cloudTerminalResult()`. A ready writer with ordinary pending edits is not terminal, so an ownership change during the await can produce the same stale-success shape as the former cleanup race.

Reproduced separately for checkpoint and prepare using the session's injected coordination seam:

1. Start a clean reader at revision 3.
2. Begin the barrier and defer `probeOtherWriter`.
3. Complete `take-over`, then dispatch an accepted B-roll edit.
4. Resolve the earlier probe with `{ presence: "absent", unsaved: null }`; the draft read returns null.

```json
{"type":"checkpoint-cloud","takeover":"ownership-acquired","accepted":{"accepted":true},"result":{"kind":"cloud-current","revision":3},"cloud":{"state":"pending","revision":3,"dirty":true},"saves":0}
{"type":"prepare-cloud-revision","takeover":"ownership-acquired","accepted":{"accepted":true},"result":{"kind":"cloud-prepared","revision":3},"cloud":{"state":"pending","revision":3,"dirty":true},"saves":0}
```

This is a controlled asynchronous-interleaving reproduction, not a browser interaction test. The public session API permits every step. The guard can also await a draft load after its bounded BroadcastChannel query.

Suggested fix: after the await, validate ownership, document version and cloud revision against the state that started the check. If they changed, re-enter the normal barrier for the current state, including the waiter/owed-commit path when now dirty. Do not return the captured success merely because the new state is nonterminal.

### 4. [P2] Fire-and-forget cleanup clears navigation protection before the newer draft is written

Evidence: the added [studio-editing-session.ts:3379](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3379) reaches the removal branch at [studio-editing-session.ts:3470](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3470). Its completion unconditionally sets durable/false at line 3480, without checking whether the document changed during removal.

Repro with the existing manual runtime, controlled cloud, and a deferred draft store:

1. Start a clean writer. Save returns current immediately and its new background draft removal starts.
2. Hold removal open. Make a B-roll edit, go offline, and advance 100 ms so the newer draft checkpoint queues behind removal.
3. Complete removal but hold the queued draft write open.
4. Send `beforeunload` through the actual `createBrowserStudioSessionLifecycle` listener.

```json
{"cloud":{"state":"offline","revision":3,"dirty":true},"durability":{"device":"durable","protectsNavigation":false},"stored":null,"beforePrevented":1,"afterPrevented":0}
```

`beforePrevented` was measured before completing removal; `afterPrevented` was measured while the replacement write remained pending. The listener deliberately trusts this flag at [studio-editing-session-lifecycle-browser.ts:40](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-lifecycle-browser.ts:40). The new edit has neither a cloud copy nor a Device Draft, yet closing/reloading no longer warns. Offline keepalive cannot supply a cloud copy.

The queue does prevent this cleanup from deleting a newer completed write. The demonstrated defect is premature durability, lasting until the subsequent write succeeds. Releasing that write restored the correct stored document.

Suggested fix: after removal, mark durable only if the current document is still the document whose equality authorized removal. Otherwise preserve pending navigation protection until a checkpoint of the newer document succeeds. The analogous write branch already checks document identity before declaring durability at line 3506.

## Status of earlier findings and requested fixes

| Item | Result and evidence |
| --- | --- |
| Round 3: undetectable degraded writer and first-clean reply | Partial. With explicitly null registries, collect-all waits for dirty replies and the shared rule blocks. Findings 1 and 2 cover remaining real adapter paths. |
| Round 3: Save cleanup await race | Closed for the reported writer reproduction. The owned fast path queues cleanup and returns immediately, [studio-editing-session.ts:1388](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1388). Passing hanging-store tests cover checkpoint and prepare at [studio-editing-session-cloud.test.ts:2460](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2460). Finding 3 is the remaining reader-await variant; finding 4 concerns cleanup durability. |
| Round 2: ordinary undo during save loses recovery draft | Closed for the reported case. The not-current acknowledgement schedules a draft against its new baseline at [studio-editing-session.ts:1666](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1666); the passing regression starts at [studio-editing-session-cloud.test.ts:2149](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2149). |
| Round 2: lost-response convergence leaves obsolete draft | Closed for the reported case. Current refresh paths call `dropObsoleteDraft`, [studio-editing-session.ts:1858](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1858) and `:1928`; passing tests at [studio-editing-session-cloud.test.ts:2192](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2192) and `:2213`. Cleanup completion is asynchronous now. |
| Original: undo trim while its save is in flight | Closed for the reported case. The acknowledgement's not-current branch calls `commitWindowChange`, [studio-editing-session.ts:1669](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1669); passing test at [studio-editing-session-cloud.test.ts:2275](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2275) makes two saves and restores 10–40. |
| Original: project actions bypass protection | Named guards remain wired for Render/share, Duplicate, title ideas, dubbing, batch render/retry and clip-length editing. The shared presence defect in finding 1 prevents full closure. Render checks before confirm at [clip-row.tsx:453](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clip-row.tsx:453). |
| Original: degraded in-app leave | Reported Back-to-project case remains fixed. [studio-leave.ts:8](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-leave.ts:8) tests dirty/degraded; shell opens the dialog and returns before navigation at [studio-shell.tsx:1921](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:1921). Save success automatically dismisses it at `:1898`. Leave/Stay behavior is wired at `:2617`; helper tests pass. Browser Back/Forward remains the explicitly recorded residual in audit round 4 item 9. |
| Original: false degraded header copy | Fixed for reported states. [top-bar.tsx:107](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/top-bar.tsx:107) preserves dirty state, `:151` shows offline Not saved, and `:164` supplies memory-only pending copy. Save-indicator tests pass. |
| Original: shortcut focus seeks | Fixed. [studio-shortcut-target.ts:102](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shortcut-target.ts:102) brackets focus restoration with try/finally; [transcript/caption-rows.tsx:75](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/transcript/caption-rows.tsx:75) uses `seekOnFocus`. Normal focus and throwing-restore tests pass. |
| Fable: unavailable Device Draft needs bounded cloud saves | Implemented. [studio-editing-session.ts:1310](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1310) arms only when draft storage is unavailable, with 5 s trailing / 30 s maximum delay; current/close/ownership-loss clear it. Passing timer regressions at [studio-editing-session-cloud.test.ts:1903](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:1903) through `:1984`. |
| Fable: Cmd/Ctrl-S misses focused text | Fixed for the inspected caption path. Capture handler blurs before Save at [studio-shell.tsx:2321](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:2321); blur commits synchronously through the field callback. Helper ordering tests at [save-indicator.test.tsx:147](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/save-indicator.test.tsx:147) pass. No browser interaction was performed. |
| Fable: reader exports a stale saved document | Shared writer/draft rule blocks the tested stable-reader cases, [studio-editing-session.ts:1416](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1416). Findings 1–3 prevent full closure across degraded ownership and ownership transitions. |
| Fable: unbounded action barriers | Shared 6 s timeout remains at [checkpoint-cloud.ts:4](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/checkpoint-cloud.ts:4), used by shell checkpoint at [studio-shell.tsx:1878](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:1878). Timeout tests pass. Export and leave retain their separate handling. |
| Fable: undo/redo window changes do not commit | Fixed. Dispatch checks history window changes at [studio-editing-session.ts:997](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:997); passing tests at [studio-editing-session-cloud.test.ts:2254](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2254), `:2275`, `:2313`, `:2326`. |
| Round 4: wrong-state dirty replies | Fixed for inspected/tested states at [studio-editing-session.ts:1431](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1431): reader/pending/startup return null, ready owners answer dirty, conflicts answer true, dirty refreshes conservatively answer true. Adapter sends no response for null at [studio-editing-session-browser.ts:328](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:328). |
| Round 4: content-equality acknowledgements | Correct for tested cases. Full `editorDocumentsEqual` at [studio-editing-session.ts:1637](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1637) includes the window. Equality clears a redundant obligation; differing windows still take `commitWindowChange`. Passing equality and trim regressions found no swallowed window commit. |
| Round 4: one pending rule and one batch lock query | Implemented at [studio-pending-rule.ts:40](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-rule.ts:40) and [studio-pending-elsewhere.ts:181](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:181). Passing five-clip test checks exactly one `locks.query`. Presence classification still has finding 1. |
| Round 4: draft-only refusal copy | Implemented at [studio-pending-elsewhere.ts:38](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:38), selected at `:155` and for batches at `:206`. Tests distinguish definite live dirty answers from lingering drafts. |

## Invariants and query checks

- Exactly one regular `dependencies.cloud.save` remains, at [studio-editing-session.ts:1569](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1569), inside `startCloudCheckpoint` behind the owed-version guard at `:1522`.
- Boundaries use `wakeCloudCheckpoint` at `:1494`; recovery uses `resumeCloudCheckpoint` at `:1501`, which does not advance the owed version. `payOwedCommit` at `:1610` clears paid obligations; settling current/terminal waiters clears them too.
- The degraded-draft timer is the only timed source of a new obligation. The passing suite covers healthy idle edits, retries, online recovery, recovered drafts and merge behavior with save counts.
- Three additional throwaway query tests passed with nine assertions. They proved clean-first/delayed-dirty collection, rejection of wrong targets and old request IDs, full-window waiting for all-clean replies, and temporary-channel closure on success and timeout. In those normal paths `finish` clears the timer and closes the channel at [studio-writer-query.ts:91](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-writer-query.ts:91); adapter close clears its heartbeat, removes listeners and closes its persistent channel at [studio-editing-session-browser.ts:256](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:256). No channel/timer leak was reproduced.
- A null dirty answer with a detectable writer stays conservatively unknown unless a draft supplies a stronger result. An undetectable silent writer with no differing draft remains allowed by the explicit availability policy. Findings 1 and 2 concern dirty answers that are available but never asked for.
- No additional documented-standard violation was found. This review's required changes are behavioral.

## Verification

```text
From apps/web: bun test "app/(app)/projects/[projectId]"
1525 pass
1 skip
0 fail
18957 expect() calls
Ran 1526 tests across 140 files. [25.61s]

From root: bun run --cwd apps/web typecheck
Exit 0, tsc -p tsconfig.json --noEmit

From root: bun run check:web-split
Exit 0, no backend imports, Server Actions or route handlers.
No build present; bundle not scanned.

Additional throwaway query suite
3 pass, 0 fail, 9 assertions.
```

Standalone reproduction scripts used the existing controlled-cloud/manual-runtime helpers and actual coordination/lifecycle adapters where stated. The scripts and temporary query test created for this review were deleted after execution. The earlier review's pre-existing `/tmp` helpers were left untouched. No PostgreSQL gates, builds, heavy suites, commits or source edits were performed. The only deliverable is this report.

VERDICT: changes required
