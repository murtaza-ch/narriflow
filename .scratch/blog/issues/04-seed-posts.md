# 04 - Seed posts

**What to build:** Two real, publishable posts that use only media and facts already in this repository, so the blog launches with true content and every component is exercised.

**Blocked by:** [03 - Writing guide and fact sheet](03-writing-guide.md)

**Status:** ready-for-agent

Follow `docs/agents/blog.md`. Remove the placeholder post from ticket 01.

## Posts

1. **Introducing Narriflow** (`category: product`). What it does, from a long video to a published, captioned clip. Name only capabilities that exist today: check each against `apps/web/content/docs`, the homepage copy in `app/(home)/_components/landing-data.ts`, and `packages/validators/src/pricing.ts`. Query: `Narriflow AI video clipping`.
2. **How to make word-by-word captions readable on a phone** (`category: guides`). The same idea shown in several real caption styles, with line length, emphasis and placement advice that matches how Narriflow's caption styles work (`apps/web/content/docs/caption-styles.mdx`). Query: `how to add word by word captions to video`.

## Media

Use real product output already in the repo: `apps/web/public/caption-cards`, `apps/web/public/docs/caption-styles`, `apps/web/public/landing`. Copy what a post uses into `apps/web/public/blog/<slug>/` within budget (re-encode or resize with ffmpeg if needed). Covers must be 16:9 and at least 1200 px wide, composed from real product media. No stock images, no AI-generated pictures, no invented screenshots.

## Rules

- No competitor claims in these two posts.
- No invented numbers, customers, quotes or benchmarks.
- No pricing figure that is not in the plan catalog.
- Author `narriflow`, date `2026-11-27`.

## Acceptance

- [ ] Both posts pass the content test and read as a person would write them (run the `unslop` skill over each).
- [ ] Each post uses at least one image and one video, and between them they use `Figure`, `Video` (one 9:16 loop), `Compare` and a table or steps.
- [ ] Every product claim has a source in the repo; list claim and source in a comment at the bottom of this ticket.
- [ ] Screenshots of the index and both posts at 1440 px and 390 px are saved in `.scratch/blog/evidence/`.
