# 07 - Replace illustrations with first-hand evidence

**What to build:** Each post carries at least one piece of real evidence from the product (a real export, a real source timecode, or an annotated screenshot of the app), so the posts meet the writing guide's evidence rule and give readers and AI assistants something checkable to cite.

**Blocked by:** None. Needs a real project from the owner to capture from (a long video the owner has the rights to publish, processed in Narriflow).

**Status:** ready-for-agent (deferred by the owner, 2026-11-28)

## Why

`docs/agents/blog.md` rule 2 asks every post for first-hand evidence. All seven posts currently use generated illustrations and invented examples (the bicycle tutorial, the coffee roasting exchange, the bookstore interview, the cooking lesson). The round-2 fact-check (Sol, 2026-11-28) flagged this as the one remaining gap: an illustration alone does not meet the rule.

## What to capture, per post

Use one real project for all of them where possible. Keep the generated covers. Replace or add body media as below; keep captions honest ("Screenshot", "Export from a real project").

| Post | Real evidence to add | Replaces |
|---|---|---|
| `introducing-narriflow` | A screenshot of the Clips tab with real scores and sub-scores; one real exported 9:16 clip as a loop | `clip-review.webp`, `studio.webp` (illustrations) |
| `word-by-word-captions` | One real exported clip in two caption styles, same line, side by side | the generated highlight/reveal or tiles/stack loops (keep one pair) |
| `opusclip-vs-vizard` | Optional: the same source run through the tools, per the post's own test steps (needs competitor accounts) | `test-setup.webp` |
| `youtube-video-to-shorts` | A real long video's timeline with the chosen moments and the resulting exported Short | `moments.webp` |
| `clip-starts-mid-sentence` | A screenshot of the Edit clip length dialog on a real clip, before and after moving the start | `edit-length.webp` (illustration), and the transcript example if a real one fits |
| `dubbing-vs-subtitles` | A real Pro-plan dub of one short clip next to the subtitled version | `read-or-hear.webp` |
| `schedule-podcast-clips` | A screenshot of Calendar (List view) and Queue with a real week of scheduled clips | `slots.webp`, `week-plan.webp` |

When the example in the text changes to the real one, update the prose to match (titles, quotes, timecodes) and re-run the fact-check on the changed lines.

## Rules

- No internal architecture in screenshots: hide anything showing vendor names, environment names, internal IDs, debug panels or other customers' data. Use the owner's own workspace only.
- Media budgets and formats from `docs/agents/blog.md` (stills 1600x900 WebP, loops 4:5 1080x1350, under the size limits).
- Run `bun test apps/web/lib/blog`, `bun run lint`, `bun run typecheck`, and look at each post at 1440 and 390 px.

## Acceptance

- [ ] Every post has at least one real, captioned piece of product evidence.
- [ ] Captions say which images are screenshots or real exports and which remain illustrations.
- [ ] Prose matches the real examples; changed claims fact-checked.
- [ ] Blog tests, lint and typecheck pass.
