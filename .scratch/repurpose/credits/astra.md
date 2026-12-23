# Repurpose pricing · Astra

1. **Charge 3 credits for all six, at any length.** On Business annual, 3 credits bring in about 6.5¢ against 2.5¢ average cost and 4.9¢ in the most expensive sample. Two credits lose money on that sample. I’d happily spend 3 after a 60-credit import for six drafts. The risk is that 13 videos tell us little about rare costs.

2. **Charge 1 credit for each successful rewrite, with or without a note.** Even “shorter” can cost 1.3¢ because the editor rereads the transcript. No free first rewrite, and no charge for a failed attempt, an internal retry or retrieving a result after a lost reply.

3. **A standalone “Write it” costs 1 credit.** For a set, charge 1 credit per pair of newly saved formats, rounding up. That means 0 for none, 1 for one or two, 2 for three or four, and 3 for five or six.

   Finishing a set should never cost more than 3 credits in total. For each successful retry, charge only the increase in that total. After five successes the sixth is included, even at zero balance. After four, the fifth costs 1 and the sixth is included. Tie that offer to the latest set’s failed formats, once per successful repair, without a note. If regeneration fails for one format, keep its old draft and offer the same retry there. A successful paid rewrite of that draft also closes the retry offer.

4. **Remove the monthly count everywhere.** The shared balance limits successful writes. Keep the actor rate limit, allow one write at a time per project, cap simultaneous requests per workspace and slow repeated failures, since even rejected drafts can cost us money.

5. **Keep Creator and up.** A free account could spend 1 credit on a short import and 57 on 19 sets of copy, all usable without a watermark. I’m unsure whether letting people try the writing would win enough upgrades to offset giving away that use case.

6. **Show the price before each click.**

   - “Generate all six · 3 credits” with “One credit covers two formats. If any fail, you can finish the set for 3 credits total.”
   - “Regenerate all six · 3 credits” with “This replaces each draft we can rewrite. If a format fails, you keep its old draft.”
   - “Rewrite · 1 credit” with “Replaces this draft only.”
   - “Write it · 1 credit”
   - “5 of 6 written. We charged 3 credits. Retry the newsletter at no extra cost.” Button “Retry newsletter · Included”.
   - “You need 3 credits to generate all six. Your workspace has 0 left. Credits renew on January 1 at 00:00 UTC.” Use the actual action, cost, balance and renewal date. Keep affordable actions available.

7. **Replace ContentGeneration with a dedicated Repurpose debit table.** Cleanup caches an analysis, dubbing follows a workflow, and Repurpose needs expiring holds and a record of which formats succeeded. Add its live holds and settled charges to periodUsage under ADR 0012, keeping receipts after project deletion.

8. **Protect the last credits.** Use the exclusive workspace usage lock and admitFeatureDebit to hold the quoted maximum in the acceptance month. Save drafts and settle once in one transaction, release unused credits, expire abandoned holds and reject late writes. The writer allows 75 seconds for the editor alone, so cleanup’s 60-second expiry is too short.

   Reuse a request ID on network retries. Reject stale repair prices before calling the model. The API accepts two to five formats too, so apply the same pair rule to those requests.

   Five hour-long imports exhaust Creator’s 300 credits. Show the shared balance before import and explain that four such imports with sets leave 48 credits. I’d feel misled discovering that tradeoff only after my fifth upload.
