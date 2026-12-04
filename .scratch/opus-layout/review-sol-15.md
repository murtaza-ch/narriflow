# Review of tickets 32 and 33

Reviewed only the supplied `t32-33.diff`, with surrounding admission, render settlement, watermark clearance, receipt recovery, source preparation, API error handling, and Studio code read for context. No implementation files were changed.

## Findings

- **P3, nonblocking: the retry tests replace the behavior whose safety they claim to verify.** `packages/services/src/clip-export-repeat.test.ts:104`. The retry stub always increments the count and changes the requested variants to pending. It never checks `expectedRetryCount`, eligibility against a live parent, or durable dispatch. Both receipt reads also always return null at lines 82 and 86, and the test at line 131 checks only receipt count. A regression that removed the real retry-count predicate could let a delayed manual retry reset a newer failed attempt and admit another run, while these tests would still pass. Likewise, storing the pre-retry snapshot in the receipt would not fail their assertions. Add focused fake-boundary tests that execute the real transaction helper with a stale count and inspect the stored receipt value and replay behavior. This is a coverage limitation, not a defect found in the current implementation.

## Correctness assessment

Ticket 32 follows the specified sequence. `create` holds the epoch share lock, Workspace usage lock, Project advisory lock, Project row lock, and Clip row lock before the upsert and retry. The extracted retry helper re-enters the already-held epoch and advisory locks. It introduces no new acquisition of Workspace, Project, or Clip locks after taking child locks. Render settlement and admission remain serialized by the Project advisory lock; render child commands acquire its shared form. Watermark clearance enters through the same render-admission lock helper.

The extracted retry body preserves the previous manual retry implementation. Its query still requires the expected retry count, failed variant and render statuses, and an absent or terminal render parent. Only eligible failed variants reset; completed variants remain intact. The successful retry admits or joins a run and dispatches it, and `create` skips the second handoff. Pending renders remain available to the existing work-set adoption or frozen-run drain path. If no retry is eligible, ordinary handoff remains safe; repeated dispatch registration uses the stable execution identity.

A manual retry that wins first changes the state before `create` reads under admission serialization. A manual retry that read an older count and loses sees no eligible variants through its count fence. The receipt value is read after aggregate synchronization, with `reused: true`. Replaying the same key bypasses preparation and mutation, recovers the existing handoff, and returns current export state without re-queueing failed work. A fresh key can request the retry. A partly failed export correctly retains its completed variants; its aggregate may be `rendering`, rather than `queued`, because some variants are already complete.

Ticket 33 calls `liveSourceOf` directly with every field that rule consumes. It adds no independent source-validity rule. The create check runs in preparation before the mutation transaction and receipt creation. Failed retries check before resetting anything, including dub export retries. The no-failed-variants branch retains existing handoff recovery. The source rule uses the current Project source revision and matching artifact binding, without assuming revision 1 or excluding whole-source captioned videos or dubs. Captioned-video admission remains outside the change as specified. Source disappearance after the preflight remains the ticket's explicit excluded race.

`source_unavailable` has kind `unprocessable`; the shared API adapter maps that kind to 422 and preserves the message. The Studio refusal set now routes it to the server-message toast. Public REST uses the same export service and error-kind mapping. No error-code enum needs an OpenAPI update.

## Verification

74 tests passed across the two new files and the existing clip-export service, workflow lifecycle, operation receipt, and API error suites. The new source tests cover the ticket's listed invalid-source cases. Missing direct coverage includes probe mismatch, a matching source at a later revision, actual retry reset/dispatch, stored receipt contents, replay, and concurrent manual retry behavior. These paths were reviewed in code. PostgreSQL and heavy suites were not run, per the owner ban; the existing PostgreSQL retry suite cannot serve as executed evidence for this review.

Verdict: correct and valid
