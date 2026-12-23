# Repurpose credits: the design

Built 2026-12-24. The rules live in ADR 0012 (amended 2026-12-24); this file keeps the reasoning and the reviews.

## Settled by the owner (not up for review)

- A full set of six formats costs **5 credits**, at any video length. Regenerate is a full set.
- One format costs **1 credit**: a rewrite, or a missing format written alone.
- In a set, **each failed format takes 1 credit off**, never below 0. Nothing written costs nothing.
- Creator, Pro and Business only. The monthly count (30/90/180) is removed everywhere.

One formula covers the API's sets of two to five formats too: `max(0, min(5, asked) - failed)`.

## Design

1. **Ledger.** A table `ContentCreditDebit` replaces `ContentGeneration`. Same pattern as `DubCreditDebit` and `SpeechCleanupAnalysis`. Three states: reserved, settled, released. `periodUsage` adds it to the month's total.
2. **Hold.** One transaction: read execution admission, take the exclusive Workspace usage lock, refuse if a live hold exists for this Project,
   `admitFeatureDebit` for the full price, insert the hold with a 4-minute expiry.
3. **Write.** Model calls run outside any transaction, inside the HTTP request (18 to 54 s measured; retries bounded, see `content-suite-writer.ts`).
4. **Settle.** One transaction: usage lock, compare-and-set the hold to settled at the final price, then upsert the pieces. An expired hold
   cannot settle, so its pieces are not saved.
5. **Failure.** Any throw releases the hold. A Worker that dies leaves it to expire; the hourly sweep marks it released.
6. **Closed tab.** The route hands the same promise to `waitUntil`, so the work goes on for up to 30 s after a disconnect. Longer work is cut off, unsaved and uncharged.
7. **Every request names the pieces it replaces** (`replaces`: each written format's `updatedAt`, as the screen shows it; required). Under the
   lock the server compares them with what is saved and refuses a mismatch with `content_changed`, free. Every charged request changes at least
   one of the pieces it asked for, so a retry after a lost response, or a click on a stale screen, is refused instead of charged.
8. **Readers of credit debits to extend:** `periodUsage` and the sweep in `processing-usage.ts`; `settledDebits` in `admin/metrics.ts`;
   `readCreditFacts` in `admin/workspaces.ts`.
9. **To remove:** `contentGenerationsPerMonth`, `contentGenerationRequirement`, the `contentGenerations` limit in `plan-features.ts`,
   `authenticated-request-browser.ts` and `pending-business-workspace.service.ts`, and their tests.

## What the user reads

- Buttons: "Generate all six · 5 credits", "Regenerate · 5 credits", "Rewrite · 1 credit", "Write it · 1 credit".
- Under the first Generate: "If a format fails, you pay 1 credit less. If nothing is written, it's free."
- Regenerate dialog: "This writes all six formats again for 5 credits and replaces the pieces below. A format that fails keeps its old piece and
  costs 1 credit less. To change only one, open it and choose Rewrite for 1 credit."
- Partial set: "Could not write: X thread. You were charged 4 credits instead of 5. Open it to try again for 1 credit."
- Not enough: "Writing all six formats needs 5 credits, but the workspace has 2 of 300 Creator credits left this month. Credits renew on
  2027-01-01 (UTC), or upgrade for more." (the existing refusal, with the upgrade dialog)
- In progress: "This video is already being written. Try again in a few minutes"
- Stale screen: "These pieces changed since you opened them, so nothing was written or charged. Read the new ones first"
- Pricing page: "Repurposing into six written formats, 5 credits a set". The FAQ "How do credits work?" and `introduction.mdx` say which
  features use credits besides imports.

## After Astra's review (`review-astra.md`, 2026-12-24)

Checked against the code before anything was accepted.

| Finding | Verdict |
|---|---|
| Lost response, then a retry, charges twice | True. Fixed by `replaces` (7) instead of an idempotency key with stored receipts: one check covers this and the next finding. |
| A stale tab overwrites another member's paid pieces | True. Same fix. Writing is also disabled while the pieces could not be loaded. |
| A Workspace suspended or closed mid-write is still charged | True, and the suspend dialog promises the opposite. Settlement requires an active Workspace. Suspension itself needs no change: the hold expires within 4 minutes. |
| A downgrade just before the hold lets Free write | True, a window of milliseconds. The plan is read again under the lock, as dubbing does. |
| The migration breaks the old Worker's Business checkout reuse | True for the minutes between migrating and deploying. Accepted: there are no users, and the tab breaks in that gap already. Stated in the migration. |
| A database slot is held while the models write | True: up to a minute of one of six per isolate. The client is released after the hold. |
| Provider errors, response fields, `afterResponse` wiring | True of the draft. Part of the build. |
| Balance not refreshed; admin's Project usage list shows imports only | True. The balance is refreshed. The admin totals include these credits; the list keeps to imports, as it does for cleanup. |
| Tests miss lock order, failed saves, suspension, months | True. Added. |
| Settlement can time out and lose a finished set | Not shown to happen. Nobody is charged if it does. Left alone. |
| Copy: "Regenerate replaces all pieces" is untrue when one fails; "a minute" is too short after a crash | True. Fixed. |

## After Astra's review of the finished code (`review-code-astra.md`, 2026-12-24)

No fault found in the charging, the locks, the database client or the tables. All eight findings were checked and fixed.

| Finding | Fix |
|---|---|
| After a lost answer, the open Rewrite form could send its old note against the new piece and be charged again | The form belongs to one version of the piece and closes when that piece is replaced. A lost connection gets its own message. |
| When the read after a conflict failed, the way to retry was hidden and stale requests stayed possible | "Load it again" always shows when a read failed, and nothing can be written until one succeeds. |
| A slow read could put the old pieces back over new ones | The read is cancelled before the new pieces are stored. |
| A set the old Worker began can save after the migration, uncharged | Deploy note in the migration: nobody writing in Repurpose. |
| A refusal for lack of credits left the old balance on the page | The balance is read again after every request. |
| The ledger tests computed the balance without looking at its SQL | The fake checks the SQL's parts and uses the Workspace, month and time bound to it. |
| "Closing the tab doesn't stop it" promised too much | Reworded to 30 more seconds, in the ADR, the route and its test. |
| "Nothing written is free" could be read two ways | "If no format is saved, there is no charge." |
