# One editor pass over the proposer pool picks, cuts and ranks the clips

**Status:** accepted, 2026-12-11. Builds on [ADR 0019](0019-serverless-execution.md) (Postgres owns execution) and [ADR 0012](0012-processing-usage.md) (credits are charged by source minutes). The evaluation, the spec and the reviews are in `.scratch/clip-selection-eval/v2/`.

## Context

Clip selection asked a cheap model for candidates, window by window, and then ranked them with a formula, a nested-overlap dedupe, a spacing rule and a timing repair. No step read the candidates against each other. Blind judges scored that product 5.26 out of 10 and marked 39% of its clips too short. One finishing call over the same pool, on a stronger model, scored 8.51 and took first place in 28 of 30 rankings. The same call on the cheaper model scored 7.52 (`findings/round4-results.md`: 10 videos, 3 judges, text only).

## Decision

- **One editor pass.** The proposer windows are unchanged: `gpt-6-luna` at medium reasoning proposes Clip Candidates. Then one call (`gpt-6.1-terra`, low reasoning) reads every candidate with the transcript around it and picks, re-cuts, scores, ranks and titles up to the requested number of clips. The old formula ranking, dedupe, spacing and repair are deleted, not kept beside it.
- **A pure validator drops bad picks one at a time.** A single bad pick is dropped and recorded, so a run may deliver fewer clips than asked. An invalid envelope or verdict list, or a nonempty answer whose every pick is rejected, fails with `selection_editor_result_invalid` and keeps no audit. A valid empty answer is different: it commits an audit with outcome `no_valid_cuts`, and the run then fails with `no_clips_detected`.
- **Auto drops weak picks after the first three.** On Auto, once three clips are kept, a pick the editor scored under 70 is rejected as `below_score_floor`, and so is one under 75 whose stored cut runs under 30 s. In blind round 8 (`length-fix/RESULTS.md`), judges said they would post these picks in 4 of 16 votes, and the kept ones in 39 of 48. On the deployed English run the floor took the median from 35 s to 51 s. Presets with a preferred range are untouched until they are measured.
- **The editor is one more `ClipSelectionWindow` row,** in the slot `windowIndex === windowCount`. `windowCount` stays the proposer count. It reuses admission, leases, capacity, the result object and its receipt, and the API Worker runs it. The migration changes one CHECK predicate and adds no column.
- **The prompts and model settings are frozen into the selection capsule** at preparation, like the proposer's. A capsule frozen under another prompt, schema or request version is refused, not answered. The editor model has no environment override.
- **Phases are one pure function** (`clipSelectionPhase`), shared by the finalization read and the finalizer: `failed`, `proposing`, `needs_editor`, `editing`, `edited`. Evidence built for an earlier phase is never applied to a later one and is never an error: the finalizer writes nothing and the parent reads again.
- **The editor insert checks under the parent lock.** `ensureEditorWindow` looks for an existing editor row and verifies the proposer receipts against the locked rows before it inserts. Two parent invocations create one editor row.
- **The editor has its own budget** (`CLIP_SELECTION_ROLE_BUDGET`): a 380 s lease, a provider call of at most 240 s ending before a 120 s settlement reserve, a 600 s operation deadline and a 9 minute Workflow step.
- **One paid attempt.** After the attempt is charged, no failure sends a second call: not a transport error, a timeout, an invalid answer, nor a Worker that died mid-call. The run fails with the provider's failure code, or with `executor_lease_expired` when a charged call reaches its lease expiry without settling. A reservation that was never charged is queued again.
- **Other typed failures.** A capsule frozen under another contract fails with `selection_input_invalid`. A pool or request above the size limit fails with `selection_request_too_large`.
- **A failed editor fails the run.** There is no fallback to unedited candidates. The user's Retry starts a new detection run and charges no further credits. A caption-only generation never creates an editor row. An empty proposer pool fails the run with `no_clips_detected` before an editor row exists.
- **The audit is part of the editor's result object.** It holds the candidates, a verdict on each, the accepted picks, the first 100 rejected picks with reasons and the total rejection count, requested and delivered counts, and the prompt version and models. Its size is bounded, and the row's receipt keeps the object for the life of the Project.
- **Score provenance is mixed, and that is the contract.** `virality`, `hookStrength` and `storyCompleteness` are the editor's scores of the final cut. `emotionalIntensity` is the proposer's score of the candidate the clip grew from, which may have had different edges. `pacing`, `durationOptimality` and the platform scores are computed. The public `scores` fields keep their names and 0 to 100 ranges.
- **`Clip.index` is editor order.** It decides automatic render order and file names. Lists ranked by score keep sorting by `viralityScore`; the Clips tab's timeline order sorts by source start time.

## Alternatives rejected

- **Falling back to the proposer's candidates when the editor fails.** The known quality is the 5.26 baseline, it would ship silently, and it keeps a second ranking path that runs only on failures. Both passes share one provider and key, so an outage usually fails the proposer first.
- **A second automatic attempt.** After a crash nobody can tell whether the provider already produced and billed an answer.
- **The cheaper model as editor.** It scored about 1 point lower and 16 points fewer of its clips were worth posting. The saving is $0.02 to $0.08 per video.
- **An audit column on the window row.** It needs a schema change and an exception to the trigger that makes completed rows immutable, for a reader that does not exist yet.

## Consequences

- Scores read lower than the old formula's: over 154 delivered clips in the test runs the median was 76 and the maximum 86. The score filter splits at 75. `minScore` in Finishing stays a literal threshold, so a Recipe set to 85 or more usually picks nothing and Finishing is skipped. No stored setting is rewritten. Scores from before and after this change are not comparable.
- Short delivery is common on short videos, and the Auto score floor makes it more common: a request for 10 on a 30 minute video delivered 6 or 7 in the test runs. The product does not explain it yet. A correct line needs requested and delivered counts scoped to the detection run.
- User guidance (specific moments, tone, auto hook, Performance Guidance) reaches the proposer only, so the editor can rank a requested moment out.
- A transient provider error on the editor call fails the run. If that is common, the fix is an automatic retry of the whole detection run, which is a product decision.
- The editor adds about $0.02 to $0.09 per video. Credits are charged by source minutes and do not change.
- The audit is an object in storage, not queryable by SQL.
- The selection transactions have no automated PostgreSQL gate. Their safety rests on the pure-function tests and on review.
- The dev verification run (2026-12-11, five generations from 5 to 131 minutes of source, French, English and Hindi-script transcripts) completed every editor call in one attempt in 42 to 63 s, the largest at 88,000 tokens. No call ran past 120 s, so two limits remain unverified: a 9 minute Workflow step, and the deployed Worker holding a provider request open past 120 s. If the second fails, the editor call moves to a submit-and-poll form.
- On the 2 to 3 minute preset, a 30 minute video produced three clips over 120 s from 31 candidates. A 134 s trim of one exported at the revision's length.
- Auto clip length follows the moment. A request-level "Prefer 45–90 seconds" raised the English median to 50–67 s, but judges marked 17% (French) and 21% (English) of their votes on those sets too long. A proposer length line moved candidate medians in opposite directions (English up 3 s, French down 7 s), so it had no consistent effect. On a 5 minute video built from 30 s examples, no tested change moved the median past about 38 s without quality loss.
