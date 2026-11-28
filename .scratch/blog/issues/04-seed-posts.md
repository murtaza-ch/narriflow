# 04 - First three posts

**What to build:** Three publishable posts with generated covers and real product media in the body, so the blog launches with true content and every component is exercised.

**Blocked by:** [03 - Writing guide and fact sheet](03-writing-guide.md)

**Status:** done (2026-11-28)

Changed 2026-11-28 by owner decision: covers are generated images in one Narriflow cover system (see [../cover-brief.md](../cover-brief.md)); the text comes from a multi-model pipeline (see [../writing-brief.md](../writing-brief.md)): three models draft, blind judges rank, the orchestrator merges and edits, a web-capable model fact-checks.

## Posts

| Slug | Category | Primary query |
|---|---|---|
| `introducing-narriflow` | product | Narriflow AI video clipping |
| `word-by-word-captions` | guides | how to add word by word captions to a video |
| `opusclip-vs-vizard` | comparisons | OpusClip vs Vizard |

## Integration (the builder's part)

The final text arrives as `.scratch/blog/final/<slug>.mdx` and the covers as `.scratch/blog/covers/<slug>/cover.jpg` in the main checkout.

- Copy each post to `apps/web/content/blog/<slug>.mdx`. Remove the placeholder post.
- Copy every media file a post references into `apps/web/public/blog/<slug>/` and rewrite the paths. Stay inside the budgets (500 KB per image, 4 MB per video); re-encode with ffmpeg if needed. Covers are 1600x900 JPEG.
- Do not rewrite the prose. Fix only what the content test rejects, and report each such fix.

## Acceptance

- [ ] All three posts pass the content test.
- [ ] Each post has a cover, at least one image and one looping clip; between them they use `Figure`, `Video`, `Compare` and a table or steps.
- [ ] Every competitor fact in `opusclip-vs-vizard` links to its source and carries the date it was checked.
- [ ] Screenshots of the index and all three posts at 1440 px and 390 px are saved in `.scratch/blog/evidence/`.
