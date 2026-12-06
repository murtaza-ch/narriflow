# Media Cleanup owns deferred exact-key deletion

**Serverless amendment:** [ADR 0019](0019-serverless-execution.md) revises runtime ownership and scheduling below at the single integrated cutover. See the dated amendment at the end; contract acceptance does not mean deployment is complete.

One Media Cleanup module owns durable removal of unreferenced private media after an approved producer commits its database state. A generic obligation records stable origin and cleanup class, optional Project and Clip identifiers, one exact private object key, scheduling and attempt state, an expiring claim, bounded failure state, and completion. Project and Clip identifiers are facts rather than cascading relations, so cleanup work survives deletion of its source rows.

The module admits obligations idempotently by origin, class, and object key. It owns claim, renewal, missing-object success, storage outcome classification, bounded backoff, release, rescheduling, completion, claim fencing, and identifier-safe diagnostics. The worker polls only this module. Producers still own the decision and database transaction that create cleanup intent. Clip Editor Document Persistence creates obligations atomically with accepted mutations. Detected Clip replacement inventories renders, preview proxies, derived peaks, and dub media and admits their obligations in the same transaction that removes the old Clips.

Clip duplication admits provisional obligations before starting any remote copy. Those obligations remain under a heartbeat-renewed producer claim while copies are in flight. Immediately before adoption the producer renews once more; the duplicate transaction completes every successful copy's obligation with an adoption-specific receipt only under that still-unexpired claim and rolls back if the fenced count differs. A repeated adoption accepts only that receipt, never an ordinary cleanup completion. Failed, ambiguous, or unadopted destinations are released for Media Cleanup, and release diagnostics verify the fenced row count. A producer crash or claim takeover therefore leaves each destination either referenced by the committed duplicate or recoverable by Media Cleanup, never both.

## Considered options

We rejected one cleanup executor per producer because claim and retry policy would drift; cascading obligations from Clip because committed cleanup must survive row deletion; deleting storage inside database transactions because object storage cannot commit atomically with Postgres; best-effort callbacks because a crash loses the last object reference; and running editor and generic workers together because Narriflow has no production data that needs a compatibility period.

## Consequences

Missing objects complete successfully. Temporary, persistent, configuration, cancelled, and claim-loss outcomes remain explicit and fenced. Diagnostics include origin, class, Project, Clip, attempt, phase, outcome, failure code, and elapsed time. They never include object keys, signed URLs, provider identifiers, provider bodies, or document content. New producers must use the same admission interface and add their stable origin or cleanup class to this module before creating obligations.

## Amendment 2026-10-31: serverless execution

A producer commits exact-key cleanup obligations and their dispatches together. OperationDriver executes targeted claims through lean media functions; it replaces the cleanup polling loop. The claim predicate also checks deployment epoch, subject generation, token, owner, live lease and operation deadline. Before deletion it rechecks all current references and provisional or grant-expiry holds. An ambiguous artifact commit is read from its durable disposition and never treated as evidence that an object is unreferenced. Daily bounded continuation and the hourly exact-key backstop reuse the same expiry/cleanup transitions. Referenced or held media survives restore and stale execution.

## Amendment 2026-12-06: parked Project holds and wakes

- **Two revisit times.** A row held only because a live Project (or a Clip in it) references the object is asked again after 30 days (`PROJECT_HELD_REVISIT_MS`), no longer daily. A row held by anything else (live VisualAsset, any BrandFont row, validation or probe rows, outbound receipts, unresolved publications, an unfinished generation job) keeps the daily check. Time-based holds (grant and operation drains, receipts, ZIP expiry) still return their exact time.
- **Live means the Project exists and its purge has not started.** A deadline alone does not release anything. Between the deadline and the purge the Project is hidden and intact, and the VisualAsset removal guard counts its Clips the same way.
- **W1: admission is a wake.** Admitting an existing identity that is open, unclaimed and parked as `object_retained` sets its `nextAttemptAt` to the earlier of its current value and the admission's `notBefore` (database now when absent), then queues it. Rows never attempted, rows in storage-retry backoff, and held-claim or deferred (restore) admissions are left alone. Source-video retirement and ZIP expiry release their holds through this path.
- **W2: purge start wakes linked rows.** The purge's `plans` phase applies the same rule to the Project's open rows before queueing them.
- **A wake cannot delete early.** It only makes the hold evaluator run sooner. The evaluator still applies grant and operation drains first and re-reads every reference, so the worst case is one wasted check. The 30-day check remains the backstop for a release that has no producer wake.
