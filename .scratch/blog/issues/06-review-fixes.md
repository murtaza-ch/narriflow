# 06 - Review fixes

**What to build:** The code review (Sol) and visual review (Astra) findings on the blog, fixed.

**Blocked by:** [01](01-blog-system.md), [02](02-media-components.md), [04](04-seed-posts.md), [05](05-site-identity.md)

**Status:** done (2026-11-28)

Review screenshots: `.scratch/blog/evidence/review/*.png` (taken before the generated podcast stills were removed from the posts in `d09dfca5a`).

## Code (Sol)

- [x] **Loops can be paused.** `app/(home)/blog/_components/media-client.tsx`: every looping video gets a visible pause/play control (keyboard reachable, labelled, quiet styling on paper, no border). Listen for `prefers-reduced-motion` changes: turning it on pauses every loop immediately and stops autoplay; under reduced motion a loop shows its poster until the reader presses play.
- [x] **YouTube facade makes no third-party request before the click.** Replace the `i.ytimg.com` thumbnail with a local placeholder (CSS, title and a play button); the iframe to `youtube-nocookie.com` loads only on click. Drop `i.ytimg.com` from anything that only the facade needed, if nothing else uses it.
- [x] **Mobile menu closes on page navigation** between blog routes (`app/(home)/_components/nav.tsx`): call the existing close handler from the page links' navigation. Homepage hash links keep working on `/`; on blog pages they go to `/#section`.
- [x] **`VideoObject` only when the video is on the page.** Emit it only if the post body renders a matching `Video` or `YouTube` (same `src` or `youtubeId`). The content test fails a post whose `video` frontmatter has no matching embed.
- [x] **Content test** also validates the frontmatter `cta.href` with the existing internal-link check, and rejects Markdown image syntax in posts (use `<Figure>`, which carries dimensions).
- [x] **Author lookup** uses `Object.hasOwn`; `author: constructor` fails.
- [x] **RSS `lastBuildDate`** is the latest `updated ?? date` across the included posts.

## Design (Astra)

- [x] **Wide tables on phones.** A table with four or more columns (the comparison table) gets a mobile `min-width` around 660 px inside its existing horizontal scroll, with the first column sticky on an opaque paper fill. Two-column tables keep fitting the screen. Scope with a selector such as `table:has(th:nth-child(4))`.
- [x] **Measure.** Paragraphs, lists and blockquotes in `.lx-prose` get a `max-inline-size` that yields about 65 to 70 characters per line at desktop size (start near `35em`, measure, adjust). Tables, figures, clips and compares keep the full column. Keep the 18 px / 1.7 body and the h2 spacing.
- [x] **Grid with two cards.** On desktop, a grid row holding exactly two cards (the index after the featured post, and related posts) uses two equal columns instead of leaving a third empty.
- [x] **No eyebrow on cards.** In `PostCard` order: cover, title, description (featured only), then the category and date line.
- [x] **On this page lists `h2`s only.** The `h3` FAQ questions stay in the article but leave the rail.
- [x] **End-of-post action does what it says.** If the homepage `LinkForm` works outside `LandingShell` unchanged, render it in `PostCta` when the CTA href is `/` so the reader can paste a link right there; otherwise keep a button. Do not change homepage behaviour.

## Verification

`bun run lint`, `bun run typecheck`, `bun test apps/web/lib/blog`, `bun run check:web-split`. Screenshots of `/blog` and the three posts at 1440 and 390 after the change, in `.scratch/blog/evidence/after/`.

## Result

- Measure: `max-inline-size: 32em` on paragraphs, lists and blockquotes. Measured in Chrome at 1440 px (18 px Geist, 576 px wide): median 68 characters per line, mean 68 to 69 across the three posts. 35em measured 75, too long. At 390 px the column is 350 px, median 43.
- `LinkForm` already rendered unchanged in `PostCta` for posts without a `cta`, so a `cta` to `/` now shows the same form under the post's own label. Other hrefs keep the link.
- `VideoObject`: `blogPostingJsonLd` takes the post's MDX source (`getText("raw")`, read at static generation) and checks it with `bodyRendersVideo`, the same rule the content test uses.
- `i.ytimg.com` stays in `next.config.ts`: the projects UI (`app/(app)/projects/_lib/youtube.ts`) still loads YouTube thumbnails from it.
- Markdown images are rejected, so `img: ZoomImage` left the blog MDX map (it only served Markdown images).
- Behaviour checked over CDP: loops autoplay in view, pause and resume from the button, pause at once when reduced motion turns on, and stay on the poster under reduced motion until played; the YouTube facade makes no YouTube request before the click; the mobile menu closes on a blog navigation; the wide table's first column stays put on paper while the rest scrolls.
- Screenshots: `.scratch/blog/evidence/after/` (index and posts at 1440 and 390, plus `youtube-facade-1440.png` from a temporary draft and `opusclip-vs-vizard-table-scrolled-390.png`).
