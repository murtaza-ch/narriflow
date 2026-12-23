# Repurpose credits: Opus 5.5

Rule in one line: **all six = 2 credits, one format = 1 credit, nothing written = 0.**

## 1. Full set: 2 credits, the same for every video

2 credits pays for the average set on every plan ($0.043 earned at worst, $0.025 cost). On a 2-hour video, Business annual loses about $0.006 a set ($0.049 cost against $0.043 earned). That user already paid 120+ credits to import it, so the loss is small and rare. If the price grew with length, the user would pay twice for the same minutes, and the button would read "37 credits" on a long podcast. That would feel like a second import fee for text. Unsure: if long videos turn out to be common, use 3 credits over 120 minutes. Do not add that before the data shows it.

## 2. Rewrite of one format: 1 credit, none free

It costs us $0.002 to $0.013 and earns $0.022 to $0.050, so 1 credit covers the worst case on every plan. A free rewrite is an unbounded loop that reads the whole transcript every time. One credit is small enough that nobody will stop pressing the button over it.

## 3. A missing or failed format, and partial sets

- "Write it" (one format alone): **1 credit**, the same as a rewrite.
- Partial set: **6 of 6 = 2 credits. 1 to 5 = 1 credit. 0 = nothing.** Charge after writing, from the count that was actually saved.

So 5 of 6 plus "Write it" for the last one = 2 credits, the price of a full set. The user never pays more than the set price to get all six, and we need no free-retry token to track. A partial set costs us about the same as a full one, so we break even on it. Failures are rare, so that is fine.

## 4. The monthly count: remove it completely

Delete `ContentGeneration`, `contentGenerationsPerMonth`, the `"contentGenerations"` limit in `plan-features.ts`, and the "/ month" row on the pricing page, all in one change. Credits stop abuse: each credit spent here costs us at most about $0.025, close to an import credit (about $0.02). Keep two guards. (a) **One write at a time per Project**: a lock or a reserved debit per Project, so a double click is not charged twice. (b) The existing request rate limit.

## 5. Plans: open to Free

A Free credit spent here costs us no more than one spent on import, so Free's worst monthly cost stays about the same (60 credits, about $1.20). Trying the feature on your own video is the best upgrade prompt. Unsure: this removes a reason to pay. The owner decides. Credits still limit Free to a few sets.

## 6. Words

- Generate: **"Generate · 2 credits"**. Under it: "Writes all six pieces from the whole video."
- Regenerate: **"Regenerate · 2 credits"**. Under it: "Replaces all six pieces."
- Rewrite: **"Rewrite · 1 credit"**. Write it: **"Write it · 1 credit"**.
- Partial result: "5 of 6 written. 1 credit used. The X thread failed: write it for 1 credit."
- Total failure: "Nothing was written, so no credits were used. Try again."
- Not enough credits: "You have 1 credit left. Writing all six needs 2. Credits reset on 1 January." Buttons: "See plans" (naming the next plan up) and "Rewrite one · 1 credit" when 1 is left.

Show the credits left next to the buttons, as cleanup does.

## 7. Storage: one shared table

Make one `FeatureCreditDebit` table with columns `kind` (`dub` | `content`), `subjectId`, `projectId`, `actorUserId`, `periodStart`, `debitSeconds`, `state` and `expiresAt`. Fold `DubCreditDebit` into it now, while the dubbing work is still uncommitted. That keeps `periodUsage` from growing a subquery for each feature. Leave cleanup's debit on `SpeechCleanupAnalysis`. Unsure: this needs the dubbing session to agree. If dubbing has already committed, a third table costs only one more subquery.

## 8. Missed

- **A lost request leaves the debit reserved forever.** Generation runs inside the HTTP request (`content-suite.service.ts:182`). If the Worker dies after reserving, `giveBack` never runs. `DubCreditDebit` has no `expiresAt`, and the dub reserved sum has no expiry filter (`processing-usage.ts:409`). Give the content debit a short `expiresAt` (2 minutes), and filter on it as cleanup does.
- **Reserve 2, settle 1 or 2.** Reserve the full price up front, so a user with 1 credit cannot start a set. Then settle the real price after the rows are saved. Settle in the same transaction as the `contentAsset` upserts, so the user is never charged for pieces that were not saved.
- `admitFeatureDebit` refuses an inactive Workspace and closed admission. Keep both. Also check `requirePlanFeature` before reserving, as today.
- The `plan_limit_reached` upgrade path in the panel must change to `credits_exhausted`. Otherwise the old "30 / month" text appears.
- Usage history must label these debits "Repurpose" with the Project name, or a user will see credits go and not know why.
- The note on a rewrite adds tokens. Cap its length (it may already be capped) so the worst case stays near $0.013.
