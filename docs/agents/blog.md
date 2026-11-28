# Writing a blog post

Posts are MDX files rendered at `/blog/<slug>` in the homepage's paper look. A post earns search traffic and AI-assistant citations only when every fact in it is true and checkable, so the evidence rules below come before the prose.

## Files

- The post: `apps/web/content/blog/<slug>.mdx`. The slug is the file name, kebab-case, one search intent per post. `index.mdx` is reserved.
- Its media: `apps/web/public/blog/<slug>/`, referenced as `/blog/<slug>/<file>`. Every folder there belongs to a post.
- Competitor facts: `apps/web/content/blog/facts/competitors.md`. Not a post; the loader ignores the folder.
- Authors: `apps/web/lib/blog/authors.ts`. Use `narriflow`. Add a person only with the real name, role and profile URL the owner gives you.

## Frontmatter

```yaml
---
title: How to add word-by-word captions to a video   # the h1 and the title tag; 60 characters or fewer
description: Line length, timing and placement for captions that appear one word at a time, and how to do it in Narriflow.   # 70 to 160 characters
date: "2026-11-28"          # quoted; the publication day
updated: "2026-12-10"       # optional; only for a substantive change; never before date
author: narriflow
category: guides            # guides | comparisons | product | data
cover:
  src: /blog/word-by-word-captions/cover.jpg   # 16:9, 1600x900 JPEG or WebP
  alt: What the cover shows
cta: { label: Try the Headline caption style, href: /docs/caption-styles }   # optional; default is "Try Narriflow free"; href "/" shows the paste-a-link form under the label
video:                      # optional; the post's main clip, emitted as a VideoObject; the body must render it (a <Video> with this src or a <YouTube> with this id)
  title: ...
  description: ...
  thumbnail: /blog/<slug>/poster.webp
  uploadDate: "2026-11-28"
  src: /blog/<slug>/clip.mp4        # or youtubeId: <11 characters>
draft: true                 # optional; hidden in production, tagged "Draft" in development
---
```

The schema is `packages/validators/src/blog-frontmatter.ts`. Unknown keys fail it.

## Components

No `h1` in the body; the title renders as the `h1`. Use `##` for sections and `###` under them. Three or more `##` headings add the "On this page" rail, which lists the `##` headings only.

- `<Figure src="/blog/<slug>/still.jpg" alt="..." caption="..." width={720} height={480} />`: an image. `width` and `height` are the file's own pixels. Markdown image syntax (`![]()`) fails the content test: it carries no dimensions.
- `<Video src="/blog/<slug>/clip.mp4" poster="/blog/<slug>/clip.webp" caption="..." loop width={400} height={500} />`: a self-hosted clip. `loop` makes a muted loop that plays only in view, with a pause button, and waits on its poster under reduced motion; without it the clip has controls. A portrait clip (9:16 or 4:5) sits in a phone-sized column.
- `<Compare a="..." aPoster="..." aAlt="..." aLabel="Before" b="..." bPoster="..." bAlt="..." bLabel="After" caption="..." width={400} height={500} />`: two images or clips side by side, stacked on phones. Both sides share one size. A clip side needs its poster.
- `<YouTube id="<11 characters>" title="..." />`: a click-to-load YouTube player, for anything longer than a short loop. Nothing loads from YouTube before the click; the placeholder shows the title.
- `<Steps><Step title="...">...</Step></Steps>` for a procedure; a Markdown table for a comparison.
- `<Note>`, `<Tip>`, `<Warning>`, `<Accordion title="...">` for asides. Use them sparingly.

## Media

- Covers and in-post images and loops are generated in one visual system (paper, graphite, ultramarine, caption yellow): see `.scratch/blog/cover-brief.md` and `.scratch/blog/asset-brief.md`. Generate people and scenes with an image model; set every caption, label and number in code so the text is exact. Caption an image that looks like the product as an illustration; never call a generated image a screenshot.
- Stills are 16:9 at 1600x900 WebP with the subject filling about 90 percent of the frame and labels readable at 720 px wide. Loops are 4:5 at 1080x1350, 3 to 5 seconds, H.264 with a poster.
- Look at a file before you describe it. Alt text says what is in the picture; the caption says what to notice.
- Budgets, enforced by the content test: 500 KB per image, 4 MB per video. Re-encode with ffmpeg to fit. Anything longer than a short loop goes on YouTube.

## Editorial rules

1. Open with a short paragraph that answers the query in its own words.
2. Carry first-hand evidence: a real export, a source timecode, an annotated screenshot or a reproducible test. For any benchmark, state the method and its limits.
3. Check every claim about Narriflow against the docs (`apps/web/content/docs`), the plan catalog (`packages/validators/src/pricing.ts`) or the code. Name only what exists today.
4. Take competitor facts only from `apps/web/content/blog/facts/competitors.md`. Link each one to its source with the date it was read, and re-verify it on publication day; update the row when it changed. A fact with no dated primary source stays out.
5. One post per search intent. Before writing, read the existing posts; extend one rather than near-duplicate it.
6. End on one next action matched to the post, set in `cta`.
7. Link to at least two docs pages, to `/pricing` where price comes up, and to related posts, with descriptive anchor text.
8. Never expose internal architecture: no vendors, models, hosting, databases, queues, internal service or code names, file paths, or how a feature is implemented. Describe what the reader sees and can do in the product, in the words the docs use.
9. Run the `unslop` skill over the draft.

## Checks

Run `bun test apps/web/lib/blog` (frontmatter, slug, author, cover, alt text, no Markdown images, media sizes and existence, internal links and the `cta` link, the `video` embed), then `bun run lint` and `bun run typecheck`. Look at the post in `next dev` at 1440 px and 390 px wide.
