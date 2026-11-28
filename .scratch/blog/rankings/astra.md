# Astra's blind ranking (2026-11-28)

Full report: Astra ranking thread. Letters are per post (see blind/). Totals out of 50.

| Post | A | B | C | Base pick |
|---|---|---|---|---|
| introducing-narriflow | 37 | 46 | 47 | C |
| word-by-word-captions | 36 | 49 | 45 | B |
| opusclip-vs-vizard | 36 | 48 | 46 | B |

Best titles: intro "Narriflow AI video clipping: what it does and what it costs" (A+B); captions B; comparison A "OpusClip vs Vizard 2026: plans, free tiers and limits".
Best descriptions: intro B; captions B; comparison B.
Best openings: intro B; captions B; comparison B (keep its methods paragraph).

## Errors to fix in the merge

- Caption only is capped at three minutes (`packages/validators/src/clip.ts:246`, `error-messages.ts:101`). Every draft that recommends Caption only for a finished video must say so.
- Clip sorting offers virality, hook strength, duration and timeline order only (`clips-panel.tsx:64`), not every sub-score.
- `source-podcast-wide.webp` is 1536x1024 (3:2), not 16:9.
- Cutout has no enlarged hero word; "Dynamic styles stack around one large word" needs that exception.
- The public API can propose a post; a person accepts it in Narriflow. Do not say the API drives the whole workflow to publication.
- Burn-in is not part of the definition of word-by-word captions (timed text can do karaoke too).
- Word count per caption: Classic 1 to 5, Dynamic 2 to 5, Motion has fewer controls.
- Unsupported generalisations to cut: "size is the strongest emphasis, then color, then motion"; "past four the type has to shrink"; viewers "stop trusting".
- Marker's stack overlaps the speaker's shirt; describe it as it is.
- OpusClip documents one credit per original minute for clipping: https://help.opus.pro/docs/article/how-are-credits-consumed (Astra checked it live). Narriflow 300 credits for $15 beats OpusClip Starter 150 for $15; Vizard's 600 for $29 buys slightly more standard minutes per dollar than Narriflow.
- Vizard v2 1.25x applies to the API `clip_v2` option only (blog release), v1 default. Leave it out.
- Do not equate OpusClip Enterprise and Business.
- Do not call Vizard's 128 subtitle-translation entries "the most".
- Language count: say "100+" (matches the linked quickstart), not 101.

## Sections to keep

- Intro: who it's for (B stills); what makes a moment worth clipping (C); episode to published clip (C steps + B's "that's why I did it" extend example); cost (C's episode maths + A's annual column); how to try (A's 20-minute first project).
- Captions: words at once (B); pop vs whole line (B + A's Hollow/Cutout compare); placement (C); readability/contrast (C); timing table (B); in Narriflow (B + Caption only limit); three ways (B); export questions (B).
- Comparison: table (C, with annual cash prices); free plan (B); footage per plan (B + C's fourth-account example); client file (B); posting calendar (B); test on your own footage (B); questions (C + B's "$14.50 or $29").
