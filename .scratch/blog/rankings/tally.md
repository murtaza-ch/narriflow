# Ranking tally (2026-11-28)

Each judge preferred its own model's draft at least once, so bases are chosen on scores from the two judges who did not write that draft.

Key: writer-1 = Opus, writer-2 = Sol, writer-3 = Astra.

| Post | writer-1 | writer-2 | writer-3 | Base |
|---|---|---|---|---|
| introducing-narriflow | 38.5 (Astra 37, Sol 40) | 40.5 (Astra 46, Opus 35) | 41.5 (Opus 38, Sol 45) | writer-3 |
| word-by-word-captions | 35.5 (Astra 36, Sol 35) | 42 (Astra 45, Opus 39) | 43.5 (Opus 41, Sol 46) | writer-3 |
| opusclip-vs-vizard | 35.5 (Astra 36, Sol 35) | 42 (Astra 46, Opus 38) | 41.5 (Opus 39, Sol 44) | writer-3 prose + writer-2 table |

Sol's own picks (it wrote writer-2): intro writer-3, captions writer-3, comparison writer-2.

## Sol's extra findings (beyond astra.md and opus.md)

- Free has zero connected social accounts; publishing needs a paid plan. Say so where publishing is mentioned.
- Calls to action: anonymous `/upload` lands on sign-in. Use the homepage (`/`) link form or `/?auth=sign-up`.
- "Do captions use credits? No" is wrong for a new Caption only import (it spends source-minute credits); restyling an existing clip is free.
- Emphasis controls need a style with editable emphasis; joining needs a following word in the same cue.
- Dynamic word count clamps to 2 to 5; the minor-word rule is not absolute.
- Top 15% / bottom 20% is Narriflow's design estimate, not a platform measurement.
- Vizard Free scheduling: pricing card marks "Schedule social posts" unavailable on Free, but a help article says all users can auto-schedule AI clips. Scope to the pricing card or omit.
- OpusClip rounds partial minutes down; Narriflow counts started minutes.
- OpusClip Free: last day a clip is exportable. Vizard and Narriflow: project expiry. Narriflow paid: 28-day download grace after paid access ends (`project-retention.service.ts:42`).
- Three-hour session fits Pro or Business on Narriflow.

## Final scoring, round 2

Opus: intro final 42 (best draft 41), captions 43 (41), comparison 44 (40). Edits proposed: 60-word intro opening; clip-length range contradicted by the 2-3 minute import option (`format-settings.tsx:121`); heading "Three ways" now shows two; hero-word scoring line (`caption-styles.mdx:457`); position defaults 72/50/20 (`caption-preset.ts:26-32`); Vizard paid uploads up to 10 hours / 30 GB and two-month credit rollover; table link fixes; plain text for UI labels.

Sol: intro final 43 (best draft 42), captions 45 (44), comparison 41 (ties Sol's own draft C at 41). Edits proposed: score applies to AI clips only (Caption only has none); link imports need "Get AI clips"; exports line names Free 720p watermark; file upload starts in the app, homepage takes a link; Caption only "up to" three minutes; name the Customize/Advanced/Emphasis/Join next word controls; three-styles section (move Editorial back); OpusClip sub-minute minimum and one-month carry-over (verify); Vizard Free editing (verify); Vizard auto-scheduling for all users (verify); per-cell source links.
