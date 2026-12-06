# Project Retention gives every Project at most one deadline, set by one of two clocks

**Status:** accepted, 2026-12-06. Builds on [ADR 0006](0006-workspace-billing-synchronization.md) (billing sets retention) and [ADR 0010](0010-media-cleanup.md) (cleanup deletes the bytes). The research and the owner's decisions are in `.scratch/research/data-retention/policy.md`.

Narriflow keeps a customer's Projects only as long as they pay for them. The model was already in the code. This ADR records it so the next change does not add a pause, a storage quota or a second clock.

## Decision

- **Two clocks, one deadline.** `Project.expiresAt` is the only deadline. A Free Project gets `created + 72 hours` (`free_project_v1`). A Project made on a paid plan has none. When paid access ends, every Project with no deadline gets `effectiveAt + 28 days` (`downgrade_to_free_v1`), where `effectiveAt` is the provider's time: the period end, the cancellation time, or the end of the 7-day past-due grace. A running deadline is never restarted. The 28 days live in `PAID_ACCESS_ENDED_GRACE_DAYS`.
- **Rescue by payment time.** A change to a paid tier clears every deadline that is later than the provider's `effectiveAt` (when the customer paid), while the purge has not started. Our own clock does not count. A deadline that passed before payment stays: after the deadline the Project is gone, even if it has not been purged yet.
- **Expiry hides, the purge deletes.** At the deadline the Project disappears from every read. The purge becomes eligible one hour later (`PURGE_ADMISSION_DELAY_MS`) and the daily planner starts it, normally 1 to 25 hours after the deadline, so a payment made before the deadline is still rescued if reconciliation is a little late. A user's own delete starts the purge at once. The purge deletes files through Media Cleanup obligations, then the rows, then writes a content-free receipt kept 90 days. Cleanup rows held only by a live Project are parked for 30 days and woken by the release that matters (ADR 0010, amendment 2026-12-06).
- **Warnings.** A Free Project gets one email about 24 hours ahead. A Workspace whose paid access ended gets at most three emails, never one per Project: when the 28 days start, 7 days before and 1 day before. Planning is hourly, so the times are "about".
- **The source video** never outlives its Project. In a Project kept longer than 90 days, the source becomes eligible for removal after day 90, once the Project is idle, every Clip has a preview and a render finished. A Project with no finished render keeps its source. It is not a hard cap.
- **Not offered:** pause, inactivity deletion, a storage quota, rescue after the deadline, deleting brand kits, fonts, audio or social accounts on a plan change. Those are limited by the plan and never culled. Operators never use Stripe's "pause payment collection": the subscription stays `active`, so access would stay open without payment and the 28 days would never start.

## Considered options

- **A pause.** Cancelling already keeps the paid Projects for 28 days, which covers a short break. A real pause needs a billing state, a resume date, credit rules and free storage.
- **Counting the Free expiry from creation after a downgrade** (OpusClip's rule). Rejected: 28 days from the end of paid access is longer and easier to state.
- **Rescue after the deadline until the purge runs.** Rejected: "after the deadline it is gone" is the promise, and the daily purge time would decide who is saved.

## Consequences

- Deletion is not instant. Normally a Project's files are gone within about a day of the deadline. A social post or AI job still waiting on a provider can hold a purge for at most 14 days after it started (`PURGE_PROVIDER_BLOCK_LIMIT_MS`), and the daily planner logs `project_purge_overdue` once a purge is older than 7 days. A person's own delete still refuses while an outcome is unresolved. Storage that does not confirm a delete retries forever. Copy says "normally within 2 days" and never "at the deadline".
- Copy follows the clocks. The public page is `apps/web/content/docs/data-retention.mdx`, and the pricing and billing text come from `PAID_ACCESS_ENDED_GRACE_DAYS` and the catalog.
- Not covered yet: account deletion deletes no content. It is tracked in the policy document.
