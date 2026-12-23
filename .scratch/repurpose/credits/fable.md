# Repurpose credits: Fable

Numbers: **set = 3, rewrite = 1, single missing format = 0 if a paid set owes it (else 1), partial set = full 3, failed formats owed free.**

## 1. Full set: 3 credits, the same for every video

An import credit costs us $0.02. A feature credit should never cost us more than that, or users can spend credits on the costliest thing we sell.

- At 2 credits the worst set costs $0.025 per credit: above $0.02.
- At 3 credits it is $0.008 average and $0.016 worst: always below. Business annual earns $0.065 against a worst cost of $0.049.
- 5 or 6 gains us cents and loses the button. A Creator who imports ten 30-minute videos has used all 300 credits; ten sets at 3 is 10% more, at 5 it is 17%.

Flat, because cost only doubles between 5 and 165 minutes, and the long video already paid 165 credits.

As a user: 3 credits for six pieces is "three minutes of video". I would press it. At 6 I would start counting.

Unsure: 13 videos is a small sample. If the model price or the writer changes, check that the worst set stays under $0.06.

## 2. Rewrite: 1 credit, none free

Worst cost $0.013, under $0.02. Whole numbers make 1 the floor. A free first rewrite needs a counter per format and gives a loop of free model calls. Castmagic's "unlimited" is paid for by its minute price; ours is not.

Unsure: this is the price most likely to annoy. If rewrites turn out rare, making them free later is easy. The reverse is not.

## 3. Single format and partial sets

- **Partial set:** charge the full 3 if at least one format is written. The failed ones are owed: "Write it" costs 0 for a format that a paid set on this Project failed to deliver and that still has no piece.
- **None written:** 0, as today.
- **A single format asked alone with no paid set** (possible through the API, `types` takes any subset): 1 each. General rule: `min(3, formats asked that are not owed)`. Six singles cost 6, so there is no cheaper path round the set.

Why not charge by the count written: 5 of 6 for 3 credits, then 1 more for "Write it", is 4 for one set. That feels like paying for our failure.

## 4. Remove the monthly count completely

Delete `contentGenerationsPerMonth`, `contentGenerationRequirement` and the `"contentGenerations"` limit. Credits are the limit: every call that writes costs at least 1.

The free paths (owed formats, failures) are closed by one rule: one writing call per Project at a time, taken from the reserved debit. An owed format stops being free once written.

## 5. Plans: open it to Free

On Free a set costs us less per credit than the import those credits would buy. Worst case is 60 credits spent on tiny videos and sets, about $0.30 a month, against $1.20 if spent on imports. It lets a Free user see the feature work.

Unsure: this is a positioning call. If the owner wants Repurpose as a reason to upgrade, keep `content.repurposing` at Creator; the numbers do not change.

## 6. Words

- Under Generate: **"Writes all six pieces. Uses 3 credits."**
- Regenerate dialog: **"Regenerate all six? This replaces every piece below and uses 3 credits. To change one piece, open it and choose Rewrite (1 credit)."** Button: **"Regenerate, 3 credits"**
- Rewrite form: **"Uses 1 credit."**
- Write it (owed): **"Included in the set you paid for."** Otherwise **"Uses 1 credit."**
- After a partial set: **"Five of six pieces written. The newsletter failed. Write it again at no cost."**
- Out of credits, reuse `creditsExhausted` with a subject: **"A full set needs 3 credits, but the workspace has 2 of 300 Creator credits left this month. Credits renew on 2027-01-01 (UTC), or upgrade for more."** Subject for a rewrite: "A rewrite".
- Pricing table row: **"Blog, X, LinkedIn, newsletter, show notes and quote cards: 3 credits a set"**. Today's row leaves out quote cards.

## 7. Storage: one shared table with a `kind`

`periodUsage` already sums three sources and this makes four, each with its own sweep. Make `FeatureCreditDebit` (`kind`, subject id, `periodStart`, `debitSeconds`, `state`, nullable `expiresAt`, reason). Put this feature in it and drop `ContentGeneration`. Fold `DubCreditDebit` in after the dubbing session commits; do not touch its files now. Note: cleanup has no table of its own, its debit sits on `SpeechCleanupAnalysis`.

## 8. Missed

1. **Stuck holds.** The call runs inside one request for up to 54 seconds. `giveBack` swallows its own error, and a Worker that dies never runs it. Today that loses one count; with credits it holds 3 credits all month. The hold needs `expiresAt` (about 5 minutes), as cleanup has. `DubCreditDebit` has none.
2. **Charged with nothing saved.** Reserve, write and save are three steps. Settle the debit in the same transaction as the `contentAsset` upserts.
3. **Double charge.** The route takes no idempotency key. A retry after a lost response writes and charges twice. The one-call-per-Project rule covers most of it.
4. **Admission.** Use `admitFeatureDebit` under the Workspace usage lock, not the separate advisory lock, or a set and a dub can both pass on the last credits.
5. **The takeaway.** A Creator who spends all 300 credits on imports had 30 sets and now has none. Say it in the pricing copy.
6. Show credits left in the panel, and list sets and rewrites in the Project's credit-usage view.
