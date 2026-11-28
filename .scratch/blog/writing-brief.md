# Writing brief: the first three posts

Three writers (different models) each draft all three posts. Blind judges rank the drafts. The best parts are merged, edited for a human voice and fact-checked. You are one of the writers.

## Where things are

- Product truth: `apps/web/content/docs/**.mdx` (start with `index.mdx`, `quickstart.mdx`, `caption-styles.mdx`, `publishing-queue.mdx`, `recipes.mdx`), the plan catalog `packages/validators/src/pricing.ts`, the homepage copy `apps/web/app/(home)/_components/landing-data.ts`, and `GLOSSARY.md`.
- Competitor facts: `.scratch/blog/research/competitor-facts.md` (read 2026-11-27, every row has a source URL). Use only these rows for OpusClip and Vizard. If you have web access, re-check a row before leaning on it and note any change.
- What gets cited: `.scratch/blog/research/ai-visibility.md`.
- Real media you may use (never anything else):
  - `apps/web/public/caption-cards/<style>.mp4` and `<style>.webp`: 91 real caption styles, each a 400x500 looping clip (about 2 seconds, small files) with a poster. This is the product's own caption renderer.
  - `apps/web/public/docs/caption-styles/<style>.jpg`: stills of caption styles.
  - `apps/web/public/landing/*.webp`: the homepage's footage stills (`source-podcast-wide.webp` is a wide source frame; `moment-*.webp` are vertical cuts).
  - Look at a file before you describe it. Alt text and captions must say what is actually in the picture.

## The three posts

| Slug (fixed) | Category | Primary query | Intent | Length |
|---|---|---|---|---|
| `introducing-narriflow` | product | `Narriflow` / `Narriflow AI video clipping` | People who heard the name want to know what it is, what it costs and whether it is real | 600 to 900 words |
| `word-by-word-captions` | guides | `how to add word by word captions to a video` | A creator wants captions that pop one word at a time and stay readable on a phone | 1,200 to 1,800 words |
| `opusclip-vs-vizard` | comparisons | `OpusClip vs Vizard` (also `OpusClip alternatives`, `Vizard alternatives`) | A buyer choosing a clipping tool wants plans, limits and free tiers side by side, and wants to know if there is a third option | 1,400 to 2,000 words |

Notes per post:

- **Introducing Narriflow.** What it does from a long video to a published, captioned clip; who it is for; what a plan costs (plan catalog only); how to try it. Name only what exists today.
- **Word-by-word captions.** Teach the craft first (line length, words per line, emphasis, placement above platform UI, contrast, timing) so it is useful to someone who never uses Narriflow, then show how Narriflow does it with real styles. Show the same idea in several styles with `Compare` and looping clips.
- **OpusClip vs Vizard.** A three-way comparison of OpusClip, Vizard and Narriflow from public plans and docs. State the method plainly near the top: public pricing pages and help docs, checked on a stated date, not a hands-on output test. Say where each tool wins, including where a competitor beats Narriflow. One comparison table of the facts buyers ask about (monthly price, free plan allowance, watermark, export resolution, languages, publishing). Link every competitor fact to its source. No competitor logos, no claims about output quality.

## Search and AI-answer techniques (use all of these; they are the legitimate ones)

1. **Title:** 60 characters or fewer, primary query in the first half, a concrete reason to click. Comparison titles carry the year. The `h1` is the title; the title tag and the page promise the same article.
2. **Description:** 120 to 155 characters, contains the query in natural words and says what the reader gets.
3. **Answer first.** The opening paragraph, 60 words or fewer, answers the query directly and uses its words naturally. No scene-setting before the answer.
4. **Headings people search.** Make `h2`s the sub-questions a searcher types ("How many words should a caption show at once?"), only where that reads naturally. Keep a strict `h2` then `h3` hierarchy.
5. **Snippet-shaped passages.** Under a question heading, lead with a self-contained answer of 40 to 55 words, then the detail. Use a numbered `Steps` block for a procedure and a table for a comparison.
6. **Name the things.** Use the real names searchers use: YouTube Shorts, TikTok, Instagram Reels, LinkedIn, burned-in captions, karaoke captions, 9:16, 1080p. Use natural variants of the query; never repeat it mechanically.
7. **Numbers with a date.** Every price or limit is stated exactly, with "as of 28 November 2026" where it can change, and a link to the primary source.
8. **Internal links.** Each post links to at least two docs pages (`/docs/...`), to `/pricing` where price comes up, and to the other two posts where relevant (`/blog/<slug>`). Descriptive anchor text, never "click here".
9. **Media that carries meaning.** Alt text describes the picture and, where it fits, names the caption style or the thing compared. Every clip and image has a one-line caption that says what to notice.
10. **Questions that remain.** End the guide and the comparison with three to five real questions as `h3`s, each answered in 40 to 60 words. Skip this on the intro post unless real questions remain.
11. **One next action** at the end, matched to the post (try the style, see pricing, paste a link). Set it in `cta` frontmatter.

Do not use tricks that search engines penalise: keyword stuffing, hidden text, invented reviews or ratings, fake "updated" dates, near-duplicate posts, or claims you cannot source.

## Voice

Write like a person who makes clips for a living explaining something to a peer. "We" for Narriflow. Plain words, specific nouns, real numbers. Vary sentence length. Say what is weak as well as what is good. British or American spelling, but one of them throughout (use American).

Never:

- Invent a statistic, customer, quote, test result or anecdote.
- Use: game-changer, unlock, elevate, seamless, effortless, powerful, robust, leverage, dive in, in today's, fast-paced, landscape, revolutionize, cutting-edge, supercharge, take it to the next level.
- Open with a question, a "picture this" scene, or a line about how video is everywhere.
- Write "it's not X, it's Y", triple lists for rhythm, a closing paragraph that restates the post, or a heading that is a pun.
- Use em dashes. Use bold only for a term being defined.
- Stack bullet lists where a paragraph would read better.

## Format

MDX with this frontmatter (date `2026-11-28`, author `narriflow`):

```yaml
---
title: ...
description: ...            # 70 to 160 characters allowed by the schema; aim for 120 to 155
date: "2026-11-28"
author: narriflow
category: guides | comparisons | product
cover:
  src: /blog/<slug>/cover.jpg
  alt: ...                  # describe a cover you would want; the real cover is made separately
cta: { label: ..., href: ... }
---
```

Components you can use in the body:

- `<Figure src="..." alt="..." caption="..." width={720} height={480} />` (width and height are the file's own pixels)
- `<Video src="....mp4" poster="....webp" caption="..." loop width={400} height={500} />` (`loop` gives a muted loop that plays in view; without it the clip has controls)
- `<Compare a="..." aAlt="..." aLabel="..." aPoster="..." b="..." bAlt="..." bLabel="..." bPoster="..." caption="..." width={400} height={500} />` (two images or clips side by side)
- `<YouTube id="..." title="..." />` (do not use; we have no videos on YouTube yet)
- `<Steps><Step title="...">...</Step></Steps>`, Markdown tables, `<Note>`, `<Tip>`, `<Warning>`, `<Accordion title="...">`

Reference media at the public paths it has today (for example `/caption-cards/arc.mp4`, `/docs/caption-styles/arc.jpg`, `/landing/source-podcast-wide.webp`). It is copied into the post's folder later. No `h1` in the body; the title renders as the `h1`.

## What to hand in

For each post, two files under `/Users/murtaza/Documents/dev/narriflow/.scratch/blog/drafts/<slug>/`:

- `<your-writer-id>.mdx`: the post.
- `<your-writer-id>.sources.md`: every factual claim about Narriflow or a competitor, one per line, with the repo path and line or the URL that proves it. A claim without a source must be removed from the post.

Write nothing else anywhere in the repository. Do not run builds or tests.
