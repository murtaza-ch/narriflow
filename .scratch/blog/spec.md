# Blog at `/blog`

**Status:** done on branch t3/build-public-blog-1 (2026-11-28), not merged

## Goal

A public blog at `/blog` in `apps/web` whose job is search traffic and being cited by AI assistants. Posts are MDX files in the repo, written by agents and reviewed by the owner. Posts carry images and video.

## Decisions (settled, do not re-litigate)

- **Content as files.** Posts live in `apps/web/content/blog/<slug>.mdx`. No CMS, no database. The slug is the file name. `index.mdx` is reserved by the loader and must not exist.
- **Reuse the docs MDX pipeline.** A second fumadocs-mdx collection, declared in `apps/web/lib/blog/source.ts` with `defineCollections({ type: "doc", dir: "content/blog", ... })` and `loader({ baseUrl: "/blog", ... })`. No `next.config.ts` change. Leave collection-level `mdxOptions` unset so the global preset (headings, TOC, Shiki) applies. The docs-only API-origin remark plugin is inherited and harmless.
- **Frontmatter schema** is a standalone `z.object` in `packages/validators/src/blog-frontmatter.ts`, on the same zod the docs use. Do not extend the fumadocs `pageSchema` (a second zod copy made `tsc` run out of memory).
- **Routes sit beside the homepage:** `apps/web/app/(home)/blog/`. The blog uses the homepage header, footer, fonts and paper look, not the older `(marketing)` header and not the docs shell. Delete the stub in `app/(marketing)/blog`.
- **One accessor** (`publishedPosts()` and `publishedPost(slug)` in `lib/blog/source.ts`) feeds the index, post route, static params, metadata, sitemap and feed. Nothing else reads the collection. Drafts (`draft: true`) are excluded when `NODE_ENV === "production"` and shown with a "Draft" tag in development.
- **Media.** Images and short video loops live in `apps/web/public/blog/<slug>/`. Budget: 500 KB per image, 4 MB per video file; a test enforces it. Anything longer is a YouTube embed. Covers are 16:9, at least 1200 px wide (1600x900 preferred), `.jpg` or `.webp`.
- **Covers are generated; body media is real** (owner, 2026-11-28). Covers are generated images in one Narriflow cover system ([cover-brief.md](cover-brief.md)). Images and clips inside a post that show what the product does are real product output, never generated.
- **Portrait media** is 9:16 or 4:5 (the caption-card clips in `public/caption-cards` are 400x500). Both sit in a phone-sized column. Do not change app code to re-render clips at another shape.
- **Author.** One registry, `apps/web/lib/blog/authors.ts`, keyed by id. It ships with one entry, `narriflow` (an Organization whose URL is the site origin). The registry also supports Person entries (name, role, profile URL, avatar); the owner adds real people later. Never invent a person or a bio.
- **No llms.txt and no Markdown twins for the blog.** Google states it ignores `llms.txt`, and no assistant documents using it. Not built.
- **No FAQ or HowTo structured data.** Google retired both rich results. A visible FAQ is fine when real questions remain.
- **RSS is in.** `/blog/rss.xml` is a static route handler. It is the same kind of content route the docs already have, so add it to `ALLOWED_ROUTE_HANDLERS` in `scripts/check-web-backend-imports.ts` and update the `apps/web` line in the root `AGENTS.md` to say "docs and blog content".
- **Not in this version:** category pages and filters, pagination, search, reading time, share buttons, newsletter, comments, localised posts, scheduled publishing, author pages. Add each only when a real need shows up.

## Frontmatter

```yaml
title: string            # the H1 and the title tag; they must promise the same article
description: string      # 70 to 160 characters; the meta description and the dek under the title
date: "YYYY-MM-DD"       # publication date
updated: "YYYY-MM-DD"    # optional; only for a substantive change; must be >= date
author: narriflow        # key in lib/blog/authors.ts
category: guides | comparisons | product | data
cover: { src: /blog/<slug>/cover.jpg, alt: string }
draft: boolean           # default false
cta: { label: string, href: string }   # optional; the end-of-post next action
video:                   # optional; the post's primary video, emitted as VideoObject
  { title, description, thumbnail, uploadDate: "YYYY-MM-DD", youtubeId? , src? }
```

Visible dates and structured-data dates come from these same fields. Structured dates are ISO 8601 with a time zone (`2026-11-27T00:00:00Z`).

## Pages

### `/blog` (index)

- `h1` "Blog". No eyebrow, no filler paragraph.
- The newest post as a large featured card (cover, title, description, category, date). The rest in a responsive grid of cards (cover, title, category, date). Every card is one ordinary crawlable link.
- With zero published posts the page still renders (a quiet empty state) and stays indexable.
- Metadata: title, description, canonical `/blog`, RSS `alternates`.

### `/blog/[slug]` (post)

Top to bottom:

1. Breadcrumb: Home > Blog > post title (visible, navigable).
2. `h1` title, then the description as a dek.
3. One meta line: category, author (linked to the author URL), "Published <date>", and "Updated <date>" when present.
4. Cover image (the page's largest paint; load it eagerly, with intrinsic size so layout does not shift).
5. Body in a prose column. A sticky "On this page" rail on wide screens when the post has three or more `h2`s; hidden on narrow screens.
6. One end-of-post call to action. Default: try Narriflow free. `cta` in frontmatter overrides it. Prefer the homepage `LinkForm` (paste a link) if it works unchanged outside `LandingShell`; otherwise one primary button to `/?auth=sign-up`.
7. Up to three related posts: same category first, then newest. Hidden when there are none.

`generateStaticParams` from `publishedPosts()`, `dynamicParams = false`.

Head: unique title and description, canonical `/blog/<slug>`, `openGraph.type: "article"` with published and modified times and the cover as image, Twitter large card, `robots: { "max-image-preview": "large" }`.

Structured data, server-rendered with the escaped-`<` script pattern from the Next JSON-LD guide:

- `BlogPosting`: `headline`, `description`, `image`, `datePublished`, `dateModified` (when `updated`), `author` (`Organization` or `Person` with `name` and `url`), `publisher` (Narriflow Organization), `mainEntityOfPage`, and `video` (a `VideoObject`) when frontmatter has one.
- `BreadcrumbList` matching the visible breadcrumb.

Never emit an empty string for any field; omit the field.

### Site-wide

- `apps/web/app/sitemap.ts`: `/`, `/pricing`, `/privacy`, `/terms`, `/connector`, `/blog`, and every published post with `lastModified = updated ?? date`. The marketing pages carry no `lastModified`.
- `apps/web/app/robots.ts` lists both `/sitemap.xml` and `/docs/sitemap.xml`.
- `/blog/rss.xml`: RSS 2.0, newest 30 posts, absolute canonical URLs, `force-static`.
- The homepage nav gains a "Blog" link. On blog pages its section links point at `/#product`, `/#how` and so on, and "Blog" is the current item.

## MDX components for posts

A blog component map in `app/(home)/blog/_components/mdx.tsx`. Reuse docs components by direct import where they are generic (anchored `h2` to `h4`, code block, `table`, callouts, `Steps`, `Card`, `Accordion`). Docs chrome (`DocPage`, Copy Page, API field components) is not used. Check every reused Chakra component on the paper background: the root colour mode defaults to dark.

New, blog-only:

- `Figure`: an image with an optional caption. `src`, `alt` (required), `caption`, `width`, `height`.
- `Video`: a self-hosted clip. `src`, `poster` (required), `caption`; `loop` renders a muted, inline, looping clip that only plays in view and respects reduced motion; otherwise native controls. `preload="none"`.
- `YouTube`: `id`, `title`. A click-to-load facade (thumbnail from `i.ytimg.com`, iframe to `youtube-nocookie.com` after the click). Check the enforced CSP `frame-src` allows it; extend it if not, and cover the change in `next-config-csp.test.ts`.
- `Compare`: two media items side by side with labels (before and after, style A and style B). Stacks on narrow screens.

Vertical 9:16 clips are the product's output: `Video` and `Compare` must present a 9:16 clip at a sensible width (a phone-sized column, not full bleed).

## Design

The blog must read as the same site as the homepage: paper background, ink text, Newsreader serif for titles and headings, Geist for body, the floating capsule nav and the footer. Read `apps/web/app/(home)/_components/{landing.css,fonts.ts,nav.tsx,closing.tsx,ending.tsx}` first. The owner's taste, learned the hard way:

- No borders, no hairlines, no card shadows. Separate with space and soft fills.
- No gradients.
- No eyebrow labels above titles, no filler subtext.
- Calm, sentence-case headings. Restraint. Real product media only; never stock or decorative imagery.
- Blue (`--lx-blue`) for links and the one primary action. Caption yellow only as a small accent.
- Light paper only on the blog; it does not follow the app's dark mode.

Reading comfort: a prose column of about 68 characters (roughly 720 px), body text 18 px on desktop and 17 px on phones, line height about 1.7, clear space before each `h2`, anchor targets offset for the fixed header (`--lx-header-h`). The `.lx` resets for lists and links must be scoped so article typography survives.

Load the `frontend-design` skill before building the UI. Check 1440 px and 390 px.

## Guards

- A test in `apps/web/lib/blog/` reads the MDX files directly (the fumadocs macro throws in a plain Bun test, so parse frontmatter yourself) and fails on: invalid frontmatter, a slug that is not kebab-case, an unknown author, a missing cover file, missing alt text on any image, `updated` before `date`, an internal link (`/blog/...`, `/docs/...`) that does not resolve, a referenced media file that does not exist, a media file over budget, and an `index.mdx`.
- Unit tests for the pure builders: structured data, sitemap entries, RSS XML (escaping), related-post selection, draft filtering.
- `bun run check:web-split` passes with the one new allowlisted route.

## Writing guide for agents

`docs/agents/blog.md`, linked from the "Agent skills" section of the root `AGENTS.md`. It tells an agent how to write a post: where files go, frontmatter, the components, media rules and budgets, and these editorial rules:

- Open with a short paragraph that answers the query.
- Every post carries first-hand evidence: a real export, a source timecode, an annotated screenshot or a reproducible test. State the method and its limits for any benchmark.
- Claims about Narriflow must be checked against the docs (`apps/web/content/docs`), the plan catalog (`packages/validators/src/pricing.ts`) or the code. Name only what exists today.
- Competitor facts come from `apps/web/content/blog/facts/competitors.md` (source URL and the date it was read on every row) and are re-verified on publication day. No fact without a dated primary source.
- No near-duplicate posts. One post per search intent. No tool-name-swapped listicles.
- One contextual next action per post.
- Run the unslop skill over the draft, then the checks.

## Tickets

1. [01 - Blog system](issues/01-blog-system.md)
2. [02 - Media components](issues/02-media-components.md)
3. [03 - Writing guide and fact sheet](issues/03-writing-guide.md)
4. [04 - First three posts](issues/04-seed-posts.md) (text from the multi-model pipeline in [writing-brief.md](writing-brief.md))
5. [05 - Site identity for search and AI assistants](issues/05-site-identity.md)
6. [06 - Review fixes](issues/06-review-fixes.md)
7. [07 - Replace illustrations with first-hand evidence](issues/07-first-hand-evidence.md) (deferred; needs a real project from the owner)

Research notes: [repo map](research/repo-map.md), [competitor facts](research/competitor-facts.md), [AI visibility](research/ai-visibility.md).

## Verification

`bun run lint`, `bun run typecheck`, `bun run test`, `bun run check:web-split`. No `next build`, no database gates, no heavy suites. Visual evidence: headless Chrome screenshots of the index and a post at 1440 px and 390 px, saved under `.scratch/blog/evidence/`.
