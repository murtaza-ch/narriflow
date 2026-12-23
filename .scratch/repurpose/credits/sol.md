# Sol’s Repurpose credit review

1. **Full set.** Charge 3 credits for any supported video, including Regenerate. The most expensive set measured cost 1.6¢ per credit, below the roughly 2¢ cost of an import credit, and I’d still click after spending 60 credits to import an hour. Only two videos in the sample ran over two hours, so I’d watch the cost of long or dense transcripts before revisiting the flat price.

2. **Rewrite.** Charge 1 credit for a saved rewrite, with or without a note. Release the credit if the rewrite fails and replay the same request for free if the reply was lost. A successful rewrite can cost 1.3¢, and skipping the note still runs the writer.

3. **Missing formats and partial sets.** Charge 1 credit when “Write it” saves a missing piece and zero if it fails. For a set, hold 3 credits and settle 0 for zero new pieces, 1 for one or two, 2 for three to five, and 3 for all six. Count only pieces saved by this request and keep any old pieces whose replacements failed. A five-piece result plus a successful “Write it” still costs 3 credits. If several fail, finishing the set one by one can cost more, so show what was charged and watch how often that happens.

4. **Monthly count.** Remove it from the database, plan catalog and pricing screens. The credit balance limits successful work. Keep the existing per-actor rate limit and add a server-side Workspace attempt limit that counts failures too, plus one live writing request per Project. That bounds provider spend even when failed calls return every credit.

5. **Plans.** Include Free. Its 60 shared credits let someone try the full feature on a short upload, and the same credits would otherwise pay for imports, which cost more per credit at the measured set prices. Free brings no revenue, and I’m unsure how much usage or paid conversion this unlocks. A Free user who spends all 60 on one import needs to see the writing price before they expect to generate.

6. **Copy.**
   - Generate — “Generate all six formats · 3 credits”
   - Regenerate — “Regenerate all six formats · 3 credits” with “This replaces each piece that finishes. If a format fails, you keep its previous version.”
   - Rewrite — “Rewrite · 1 credit” with “Replaces this piece.”
   - Missing piece — “Write it · 1 credit”
   - Alongside the set price — “If fewer than six pieces are saved, you’ll pay fewer credits. If none are saved, you’ll pay nothing.”
   - Insufficient credits — “You need {price} and have {balance} left. Your credits renew on {date} at 00:00 UTC.” Render both amounts with the correct credit plural and keep existing pieces available to copy.

7. **Storage.** Use a Repurpose debit table in this change. Cleanup keeps its result and hold together, and dubbing clears stranded holds by checking its Workflow Run. Repurpose needs an expiring hold tied to a writing request. Share the existing Workspace usage lock, `admitFeatureDebit` and `periodUsage`, with the charge fixed to the UTC month of admission. Settled charges survive Project deletion.

8. **Wrong charges and lost work.** The current API accepts sets of two to five formats and has no idempotency key. Give it two priced shapes, all six or one, and use a request key to replay the saved outcome and charge after a timeout. Save pieces and settle together. Give abandoned holds a deadline and reject late writes after expiry or a change to the source transcript. Return the actual charge with the failed format names and refresh the shared credit balance so members can see what happened.
