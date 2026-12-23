# Repurpose credits review

Reviewed the uncommitted change on dev against 64a36b2ff, the settled plan and ADRs 0012 and 0034. Findings are in severity order. Panel paths below are relative to `apps/web/app/(app)/projects/[projectId]/`.

## 1. BUG — A lost rewrite answer can lead to a second paid rewrite

`content-suite-panel.tsx:71–76,169–171,232–247,258–259,389–392`, `clip-action-error-copy.ts:10–11,24–26`, `packages/services/src/content-suite.service.ts:146–149,252–257`.

A member submits “make it shorter” against version A. The server saves B and settles one credit, then the response body is lost. The panel says “Could not generate repurposed content.” Its GET now returns B. Only success closes the form, so the old note and submit button remain. Pressing submit again sends the same note with B's timestamp. The server correctly accepts this as a new rewrite, replaces B and charges a second credit. Replaying the original body would have been safe. The same silent change of target happens when a focus refetch brings in a teammate's rewrite while someone is typing.

Keep the target version with the open form. If it changes, require reopening or deliberate confirmation before applying the note to the new piece. On a lost answer say the outcome is uncertain and the piece may already have been saved and charged. Preserve the note normally when the version is unchanged. Test a POST that updates the fixture's store and then throws, followed by a successful GET. The old form must no longer submit against B.

## 2. BUG — A failed refresh after a conflict hides the way to recover

`content-suite-panel.tsx:216–219,242–246,291,308–325,388–392`, `content-suite-panel.browser.fixture.tsx:170–194`.

Load A, have a teammate save B, and submit A. The 409 tells the member to read the new pieces. If the follow-up GET fails, TanStack Query retains A. The mutation error hides both the load failure and “Try again”. Since data exists, the controls still submit A and produce another 409. The existing tests cover a successful conflict refresh and a failed initial load separately.

Show the read retry whenever the list fails, even with a mutation error. Disable writes while a known conflict remains unresolved, including a failed refresh. Keep cached pieces readable. Test 409 → failed GET → successful read retry and verify that the next request uses B.

## 3. RISK — An older GET can replace a successful POST result in the cache

`content-suite-panel.tsx:202–215,224–229`, `packages/api-client/src/core/query-client.ts:7–9,65–70`.

After 30 seconds, focusing the tab during a long generation can start a read. It reads the pre-commit pieces, but its response is delayed. The POST commits, returns and installs the new pieces. The GET then completes and overwrites them. The panel can go back to an empty grid or show old copy and send stale versions. The server still refuses stale writes. I confirmed the ordering is possible in code, without reproducing the timing in a browser.

Await cancellation of the exact content query immediately before merging the POST result. The GET already consumes its abort signal. Test by delaying the GET until after the successful POST.

## 4. RISK — The previous Worker can finish an already admitted write across the migration

`packages/db/prisma/migrations/20261224130000_content_credits/migration.sql:1–4`, pre-change `packages/services/src/content-suite.service.ts:181–185,197–206,221–231` at 64a36b2ff, new service lines 252–274.

An old request can commit its monthly count before the drop, then wait on the model. Its successful save touches only ContentAsset. It can therefore still write after the drop, outside the new hold and version checks. If the two versions overlap, either can overwrite the other's work. This is separate from the documented and accepted failures of new requests and pending Business checkout during cutover. I could not confirm the deployed revision or any live requests. Exposure is low given the stated absence of users.

Add a cutover note to stop new Repurpose requests and drain existing ones before migrating, consistent with `docs/runbooks/environments.md:23`. No compatibility path is needed.

## 5. BUG — A credit refusal can contradict the balance on screen

`content-suite-panel.tsx:237–247`, `clip-action-error-copy.ts:24–26`, `packages/api-client/src/workspace/queries.ts:131–137`.

Another member spends credits after the balance loads. A set is refused with 402 and the current balance, but 402 skips the only error branch that invalidates usage. The credits menu can still show enough for the action just refused. Invalidate usage on `credits_exhausted` too. Keep the existing upgrade prompt. Test with a cached balance and a 402 carrying fewer remaining credits.

## 6. RISK — The ledger tests supply the SQL answers they aim to check

`packages/services/src/content-credits.test.ts:55–65,141–146,158–163,180–199`, `packages/services/src/processing-usage.ts:396–397,414–417`.

The fake recognizes the table name and independently adds every live hold and settled debit from every month. Removing the content term from the outer sum or dropping its expiry or month filter would still pass. The December test checks the stored period only. The two-Project test starts the second admission after the first hold exists, so it proves the visible-hold case. The lock spy recognizes any exclusive advisory key.

Keep these small tests. Check the content terms, predicates and bound Workspace, month and lock key in the fake, filter rows by the bound values, then spend January's full allowance after a December hold settles. Describe the concurrency test as admission against an existing hold. I found no defect in the current SQL by inspection.

## 7. NIT — Disconnect wording and the route test promise completion

`apps/api/src/domains/projects/routes.ts:292–295`, `apps/api/src/domains/projects/routes.test.ts:221–233`, `docs/adr/0012-processing-usage.md:74`, `.scratch/repurpose/credits/plan.md` design item 6.

The plan gives the request up to 30 seconds after disconnect. A tab closed early in a 54-second generation can still lose the work. The test immediately resolves a mock, invokes the callback itself and never disconnects. It would pass even if registration happened after writing finished. It also returns zero assets and four credits for one blog post, contrary to `packages/validators/src/content-asset.ts:95–99` and the price.

Describe the bounded grace period and expiry. Use a deferred, valid one-piece result and assert registration while generation is pending, then resolve it and check both consumers. Name the test for that handoff.

## 8. NIT — “Nothing written is free” can be read backwards

`docs/runbooks/workspace-billing.md:69`, `docs/adr/0012-processing-usage.md:72`, `packages/validators/src/pricing.ts:519–528`.

When five formats fail the one saved piece costs zero. When all six fail there is no charge. Use “If no format is saved, there is no charge.” Limit the claim about finishing a set for five credits to partially successful sets. Six separate singles after total failure cost six.

## Checks and limits

- No server-side duplicate settlement, incorrect price or admission month, permanent hold, lock upgrade, released-client reuse, or schema mismatch found. A failed save rolls back settlement. Expired holds stop counting independently of the sweep. Both transactions use the shared 20-second timeout. I could not confirm a timeout under load.
- No remaining live monthly-count copy or new accessibility blocker found. The partial result keeps earlier pieces, names failures and announces the price in an alert. The failed-refresh issue above also affects what that alert announces.
- Three focused Bun test files passed individually. They were `packages/services/src/content-credits.test.ts`, `packages/services/src/content-suite.service.test.ts` and `apps/web/app/(app)/projects/[projectId]/content-suite-panel.test.ts`. No database, migration, deployed service, broad check or Git write was used.
