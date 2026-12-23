# Repurpose tab paid with credits: brief for four independent answers

The owner has decided that the Repurpose tab will cost credits instead of a monthly count. The open question is **how many credits**.
Reviewers: Opus 5.5, Fable, Astra, Sol. Work alone. Do not read another reviewer's file in this folder.

**Read only. Change no file except your own report. Start no subagents. Run no tests, builds, migrations or paid model calls.**
Another session is moving dubbing to credits in this tree right now (uncommitted). Read it, do not touch it.

## What the feature does

It writes six pieces from the transcript of a whole video: blog post, X thread, LinkedIn post, newsletter, show notes, quote cards.
- "Generate" writes all six (18 to 54 seconds). "Regenerate" replaces all six.
- "Rewrite" writes one of the six again, with an optional note such as "shorter" (7 to 15 seconds).
- "Write it" makes one format that is missing because it failed.
- A format can fail alone: the other five are still delivered.

**Today:** no credits. One monthly count: Free 0, Creator 30, Pro 90, Business 180. A full set and a one-format rewrite each use one.
Code: `packages/services/src/content-suite.service.ts` (`reserveContentGeneration`), `packages/validators/src/pricing.ts`,
panel in `apps/web/app/(app)/projects/[projectId]/content-suite-panel.tsx`.

## Facts

**What it costs us** (measured, 13 videos). Length hardly matters, because the writing is the expensive part:

| Video | Full set |
|---|---:|
| 5 to 6 min (3 videos) | $0.014 to $0.020 |
| 11 to 18 min (4) | $0.016 to $0.024 |
| 37 to 68 min (4) | $0.024 to $0.026 |
| 131 and 165 min (2) | $0.049 and $0.042 |

Average $0.025, worst $0.049. One rewrite costs $0.002 to $0.013, because the editor reads the whole transcript again.

**Credits.** Whole numbers only. 1 credit = 1 started minute of imported video. Monthly: Free 60, Creator 300, Pro 900, Business 1800.
UTC month, no rollover, no top-ups (settled by the owner). Also paid with credits: AI speech cleanup, 1 per started clip minute;
dubbing, 5 per started clip minute (being built now). Failures are free in both. An import credit costs us about $0.02.

**What one credit earns us:** Creator $0.050. Pro $0.032 monthly, $0.026 annual. Business $0.027 monthly, $0.022 annual.

| Credits for a full set | Earned, Business annual to Creator | Our cost per credit, average / worst |
|---:|---:|---:|
| 1 | $0.022 to $0.050 | $0.025 / $0.049 |
| 2 | $0.043 to $0.10 | $0.013 / $0.025 |
| 3 | $0.065 to $0.15 | $0.008 / $0.016 |
| 5 | $0.11 to $0.25 | $0.005 / $0.010 |
| 6 (1 per format) | $0.13 to $0.30 | $0.004 / $0.008 |

**Rivals.** OpusClip has no such feature. Castmagic is the closest: plans are sold by minutes of audio, the writing is included, and two
third-party pages say regenerating is unlimited. Descript's writing tools use AI credits with no fixed price per action. No rival was found
that publishes a price per blog post or per set.

**No production users or data** (`AGENTS.md`): replace the old path in one change.

## Questions

Give one recommendation each, with the reason in one or two sentences. Say where you are unsure.

1. **How many credits for a full set?** One number for every video, or does it grow with length? A user on Creator who imports a
   60-minute video has already paid 60 credits for it.
2. **How many for a rewrite of one format?** Should any rewrite be free?
3. **How many when one format is written alone** (missing or failed), and **what if only some of the six succeed**?
4. **The monthly count:** remove it completely? If so, what stops abuse?
5. **Plans:** still Creator and up, or also Free (60 credits) now that credits limit the cost?
6. **What the user reads** next to Generate, Regenerate and Rewrite, and what they read when credits run out. Give the exact words.
7. **Storage:** the dubbing session adds its own debit table (`DubCreditDebit`), as cleanup did. Give this feature a third table, or one
   shared table for feature debits with a `kind`? `periodUsage` in `packages/services/src/processing-usage.ts` sums them all.
8. Anything missed that would lose money, charge wrongly, or annoy a paying user.

Judge it as a user too: would you feel cheated, or stop using the button, at your price?

## Report

Write to the path given in your task, at most 700 words, simple words, the eight answers in order.
End your final message with your numbers in one line: `set = N, rewrite = N, single missing format = N, partial set = rule`, then up to three
lines of reasons.
