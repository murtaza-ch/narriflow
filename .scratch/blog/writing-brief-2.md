# Writing brief: posts 4 to 7

Three writers (different models) each draft all four posts. Blind judges rank the drafts; the editor merges the best parts, edits for a human voice and fact-checks. You are one of the writers.

## Read first

- `docs/agents/blog.md`: the blog's writing guide (frontmatter, components, editorial rules). Follow it, with the media exception below.
- The three published posts, to match their voice and avoid repeating them: `apps/web/content/blog/introducing-narriflow.mdx`, `word-by-word-captions.mdx`, `opusclip-vs-vizard.mdx`.
- `.scratch/blog/writing-brief.md` (the first round's brief): its "Search and AI-answer techniques" and "Voice" sections apply in full here.
- Product truth: `apps/web/content/docs/**.mdx` (especially `index.mdx`, `quickstart.mdx`, `caption-styles.mdx`, `publishing-queue.mdx`, `recipes.mdx`, `editor-timelines.mdx`), the plan catalog `packages/validators/src/pricing.ts`, the homepage copy `apps/web/app/(home)/_components/landing-data.ts`, and `GLOSSARY.md`. You may read product code to confirm what a screen does, but write only what a user sees.
- Competitor facts: only `apps/web/content/blog/facts/competitors.md`, each linked to its source with the date it was read.

## Inspiration

These topics come from what OpusClip (https://www.opus.pro/blog) and Vizard (https://vizard.ai/blog) publish and rank for. Read the matching competitor post if one is listed, to see what searchers are given today, then write something more useful and more specific. Never copy their wording or structure.

## The four posts

| Slug (fixed) | Category | Primary query | Intent | Length | Competitor post to beat |
|---|---|---|---|---|---|
| `youtube-video-to-shorts` | guides | `how to turn a YouTube video into Shorts` | Someone with a long YouTube video wants vertical Shorts from it | 1,300 to 1,800 words | https://www.opus.pro/blog/how-to-make-short-videos-from-youtube-long-videos |
| `clip-starts-mid-sentence` | guides | `AI clip cut off mid sentence` | An editor has a clip that starts or ends in the middle of a thought and wants to fix it, and to know why it happens | 900 to 1,300 words | https://vizard.ai/blog/why-clips-used-to-get-cut-off-mid-sentence-and-how-we-fixed-it |
| `dubbing-vs-subtitles` | guides | `video dubbing vs subtitles` | A creator wants to reach viewers in another language and must choose between dubbing and subtitles | 1,100 to 1,600 words | (none; check both blogs for related posts) |
| `schedule-podcast-clips` | guides | `how to schedule podcast clips on social media` | A podcaster wants a week of clips from one episode, posted on a schedule without doing it by hand every day | 1,100 to 1,600 words | https://www.opus.pro/blog/best-tools-edit-schedule-short-form-video |

Notes:

- **YouTube video to Shorts.** Teach the craft first (which moments work, length, opening line, vertical framing, captions, title, posting) so it helps someone who never uses Narriflow, then show the Narriflow way with a link. State YouTube Shorts' own rules only from a primary YouTube source with a link and the date you read it; if you cannot open the source, leave the rule out.
- **Clip starts mid-sentence.** Explain in plain words why automatic cuts land mid-thought (a clip boundary chosen by time or by score rather than by sentence, a missing setup line, a reply without its question), how to spot it in review, and how to fix it: extend or trim the cut, keep the setup sentence, where to end. Show the fix in Narriflow (the scissors button to trim or extend, clip length at import, Find a specific moment). Do not describe how Narriflow's clip finder works inside.
- **Dubbing vs subtitles.** A fair, practical comparison: cost, effort, reach, trust, lip movement, music and effects, comprehension, accessibility, platform features, when each wins, when to do both. Narriflow's offer from the plan catalog only (voice-over dubbing on Pro and Business, with its monthly allowance and per-clip length limit; captions in the source language's script). No competitor claims unless they come from the fact sheet.
- **Schedule podcast clips.** One episode to a week of posts: pick clips, write a description per network, decide the slots, schedule, and handle approval when someone else signs off. Show Narriflow's Publish, Calendar and Publishing Queue as the docs describe them. State posting limits per plan from the catalog only. No promises about reach or best posting times unless sourced.

## Never expose internal architecture

The owner's rule for every post: no vendor or model names behind features (transcription, AI, voice), no hosting, databases, queues, workers, internal service or code names, file paths, environment names, or how a feature is implemented. Describe what the reader sees and can do in the product, in the words the docs use ("AI clipping", "virality score", "Publishing Queue", "voice-over dubbing"). If a fact only makes sense by explaining internals, leave it out.

## Media

Do not reference any existing image or video. Mark each place a visual would help with an MDX comment on its own line, describing the shot in one or two sentences and what the reader should learn from it, for example:

`{/* SHOT: still 16:9 | A long YouTube video timeline with three highlighted moments lifting into vertical Shorts | teaches: one long video becomes several Shorts */}`

Use `still 16:9` for diagrams and scenes and `loop 4:5` for a short captioned clip. Two to four shots per post. The cover is made separately; still write a `cover.alt` describing the cover you would want, and set `cover.src` to `/blog/<slug>/cover.jpg`.

## Format

Frontmatter as in `docs/agents/blog.md`, with `date: "2026-11-28"`, `author: narriflow`, and a `cta`. Use `Steps` for procedures and a table where readers compare options. End the guides with three to five real questions as `h3`s under a final `##`.

## What to hand in

For each post, under `/Users/murtaza/Documents/dev/narriflow/.scratch/blog/drafts2/<slug>/`:

- `<your-writer-id>.mdx`: the post.
- `<your-writer-id>.sources.md`: every factual claim about Narriflow, a competitor or a platform, one per line, with the repo path and line or the URL and the date read. A claim without a source must be removed from the post.

Write nothing else in the repository. Do not run builds, tests or git commands.
