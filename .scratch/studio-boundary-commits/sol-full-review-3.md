# Round 3 re-review of whole-change fixes for 015334264

Reviewed the shared, uncommitted changes on `dev` against audit section 6 and its round-2 section, both earlier whole-change reviews, and the working-tree diff. Implementation and repository test files were left untouched. This report is the only repository file written by this review.

## Findings

### 1. [P2] A degraded writer with no lock or lease still passes both barriers

Reproduced with the actual browser coordination adapter, BroadcastChannel available, Web Locks unavailable, localStorage denied, and a readable empty draft store whose writes fail. The adapter grants `degraded` ownership without registering a lock or lease at [studio-editing-session-browser.ts:195](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:195). An offline edit remains memory-only after 60 seconds.

```json
{"started":{"kind":"degraded"},"writerCloud":{"state":"offline","revision":3,"dirty":true},"durability":{"device":"degraded","protectsNavigation":true},"writerPresent":false,"directAnswer":true,"project":{"ok":true},"prepared":{"kind":"cloud-prepared","revision":3},"asked":0,"saves":0}
```

`directAnswer` is a separate call to `queryLiveWriterUnsaved`: the real degraded coordinator answers dirty, so the information is available. Both barriers skip that query because presence is false: [studio-pending-elsewhere.ts:107](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:107) and [studio-editing-session.ts:1417](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1417). They consequently authorize saved-state consumers while the writer holds unsaved edits. The degraded timer cannot protect this action while offline, and server revision fencing sees no newer saved revision.

Ask available writers independently of lock/lease detection. A timeout with no marker and no differing draft can still allow the action, preserving the stated availability policy.

Writer uniqueness also needs care in this case. I started two actual adapters with denied storage and no Web Locks; both returned `degraded`. With one clean and one dirty, the query returned `false` when the clean reply arrived first. [studio-writer-query.ts:89](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-writer-query.ts:89) accepts the first matching reply without checking the responder's ownership identity or gathering other replies. Merely querying undetected writers will not close this case unless a clean responder cannot mask another dirty responder. Exclusive Web Locks establish uniqueness; degraded coordination does not.

### 2. [P2] The new asynchronous current-checkpoint cleanup can authorize an unsaved edit

Reproduced separately for `checkpoint-cloud` and `prepare-cloud-revision`:

1. Start a healthy writer at revision 3 with a clean document.
2. Begin the operation and defer the draft load introduced by `clearStaleDraftForCurrentCloud`.
3. Make an ordinary B-roll edit while the load is pending.
4. Resolve the load with no stored draft.

```json
{"type":"checkpoint-cloud","result":{"kind":"cloud-current","revision":3},"cloud":{"state":"pending","revision":3,"dirty":true},"saves":0}
{"type":"prepare-cloud-revision","result":{"kind":"cloud-prepared","revision":3},"cloud":{"state":"pending","revision":3,"dirty":true},"saves":0}
```

[studio-editing-session.ts:1384](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1384) captures a successful result before awaiting cleanup and then checks only `cloudTerminalResult()`. A writable, pending, dirty document is not terminal, so it returns the captured success. The await is real IndexedDB work at [studio-editing-session.ts:3388](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3388), even when no draft exists.

This lets Export prepare revision 3, or Duplicate and other checkpoint consumers continue, without saving an edit made during their barrier. Revalidate the current document and revision after cleanup. If the document became dirty, enter the normal waiter/owed-commit path before returning success. Draft preservation by itself does not satisfy the cloud barrier.

## Prior reproductions

| Case | Result |
| --- | --- |
| Round 2: failed draft write with a detectable live writer | Closed for that reproduction. The in-memory dirty answer blocks both the Studio reader and project check, with zero cloud saves. Finding 1 covers the remaining undetectable-writer case. |
| Round 2: ordinary undo during save | Closed. After acknowledgement, a replacement draft contains the undo against revision 4 and its acknowledged base. Both barriers block. Exactly one cloud save remains after ten minutes. |
| Round 2: lost-response save discovered by refresh | Closed. Resume reaches revision 4/current, removes the obsolete draft, a subsequent Save succeeds, and the project check allows. Exactly one cloud save. |
| Original 1: undo trim during its save | Closed. Reproduction makes two saves, restores window 10–40 at revision 5/current, and makes no further save over ten minutes. An ordinary edit during a trim save still makes exactly one save and remains pending. |
| Original 2: degraded writer vs reader | Detectable writers now block with readable or unreadable storage. Undetectable degraded writers still bypass the barrier, finding 1. |
| Original 3: project actions bypass protection | Named action entry points remain guarded: Render, Render/share, Duplicate, title ideas, dubbing, batch render/retry and clip-length editing. The shared guard still has finding 1. |
| Original 4: degraded in-app leave | Decision tests pass. Dirty/degraded state requires confirmation, and the shell returns before navigation; Stay dismisses and explicit Leave navigates. |
| Original 5: degraded header copy | Component tests pass for offline Not saved, online memory-only copy, and healthy-draft wording. |
| Original 6: shortcut focus seeks | Tests pass for suppressed seek during restored focus, normal subsequent focus, and restoration throwing. The caption-row integration still uses that helper. |

The last three original cases were rechecked through the passing existing helper/component tests and inspected UI wiring. No browser interaction was performed.

## Other requested checks

- Temporary query tests confirmed that wrong target IDs and old request IDs are ignored. Readers do not answer, a reader querying itself times out, another clip's writer is isolated, and another user's writer on the same clip answers. The channel remains per clip across users, while draft loads remain user-scoped. No draft contents cross the channel.
- Successful and timed-out queries close their temporary channels. A persistent adapter's close removes its channel. Replies from previous requests cannot satisfy a new request because both UUIDs change. A response's `ownerId` is not checked against a current lease/lock holder; multiple degraded responders are covered in finding 1.
- A writer answers its current in-memory dirty flag. A dirty reply remains conservatively blocking if its save finishes before the reader receives it. A subsequent attempt can obtain the clean answer. No additional finding is claimed for ordinary cross-tab timing after a response.
- I delayed an unchanged-head refresh's draft removal, edited and completed a newer draft write, then let the removal delete it. The refresh helper reported pending durability and re-recorded the newer document on the next 100 ms checkpoint, with zero cloud saves. The new document-version check handles that interleaving. Removal still passes the ownership generation to storage, which rejects a newer generation; the shortcut uses the serialized draft queue. No additional permanent draft-loss reproduction was found.
- The already-current shortcut does add one IndexedDB load on every healthy writer Save/prepare, even with no draft. It queues a removal/write only when the loaded draft differs from its base. Finding 2 covers the correctness consequence of this added await; no measured performance regression is claimed.
- Exactly one regular `dependencies.cloud.save(...)` remains at [studio-editing-session.ts:1564](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1564), behind the owed-version guard in `startCloudCheckpoint`. Boundaries owe commits; recovery resumes existing obligations. The acknowledgement's `commitWindowChange` only owes a save when windows differ. No save outside the stated boundaries or degraded-draft exception was reproduced.

## Verification

Ran from `apps/web`:

```text
bun test "app/(app)/projects/[projectId]"
1509 pass
1 skip
0 fail
18907 expect() calls
Ran 1510 tests across 140 files. [24.47s]
```

Standalone scripts outside the repository reused the existing controlled-cloud/runtime/session helpers. [Round-2 and trim reproductions](/tmp/narriflow-studio-re-review-3.ts), [new failure reproductions](/tmp/narriflow-studio-review-3-races.ts), [draft-removal interleaving](/tmp/narriflow-studio-draft-removal-review-3.ts), and [query checks](/tmp/narriflow-writer-query-review-3.test.ts). The query checks passed 11 tests with 22 assertions, including the explicit reproduction of first-clean-answer behavior with two degraded coordinators.

No PostgreSQL gates, builds, heavy suites, implementation edits or repository test edits were run.

VERDICT: changes required
