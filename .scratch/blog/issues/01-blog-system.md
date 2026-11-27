# 01 - Blog system

**What to build:** `/blog` lists published posts and `/blog/<slug>` renders one, both statically, in the homepage's look, with correct metadata, structured data, a root sitemap and an RSS feed.

**Blocked by:** None.

**Status:** done

Spec: [../spec.md](../spec.md). Read all of it first.

## Acceptance

- [x] `packages/validators/src/blog-frontmatter.ts` holds the schema; `apps/web/lib/blog/source.ts` holds the collection, loader and the one published-post accessor.
- [x] `apps/web/lib/blog/authors.ts` ships the `narriflow` Organization entry and supports Person entries.
- [x] `app/(home)/blog/{layout.tsx,page.tsx,[slug]/page.tsx,[slug]/not-found.tsx}` exist; the `(marketing)/blog` stub is deleted.
- [x] The index and post pages match the "Pages" and "Design" sections of the spec.
- [x] `BlogPosting` and `BreadcrumbList` are emitted with no empty fields, from the same data the page shows.
- [x] `app/sitemap.ts` exists; `robots.ts` lists both sitemaps.
- [x] `/blog/rss.xml` exists, is allowlisted in `scripts/check-web-backend-imports.ts`, and the root `AGENTS.md` `apps/web` line says "docs and blog content".
- [x] The homepage nav has a "Blog" link and behaves on blog pages as the spec says. The homepage itself is unchanged in behaviour.
- [x] Drafts are hidden in production and tagged in development, through the one accessor.
- [x] The content test and builder unit tests from "Guards" exist and pass.
- [x] One placeholder post is enough to develop against; ticket 04 replaces it. Do not ship lorem ipsum.
- [x] `bun run lint`, `bun run typecheck`, `bun run test`, `bun run check:web-split` pass (report anything red that is unrelated to this work, with evidence it fails without your change).

## Comments

- 2026-11-27 (implementation): Done. Routes in `app/(home)/blog`, accessor in `lib/blog/source.ts`, pure builders in `lib/blog/{posts,rss}.ts`, `lib/sitemap.ts` and `lib/structured-data.ts`, guards in `lib/blog/{content,blog}.test.ts`. Reused docs components are pinned to light tokens with `chakra-theme light` on the blog root; Chakra's `_dark` condition (`.dark &`) still matches under the dark root, so blog.css restores Shiki's light token colours. The placeholder post is a draft of ticket 04's "Introducing Narriflow".
- Deviation: the frontmatter schema is imported through a new `@narriflow/validators/blog-frontmatter` subpath export (the fumadocs macro bundles `lib/blog/source.ts` with workspace packages external, so Node needs the export). It is not re-exported from the validators barrel.
- Content test mutation check: a temporary bad post (non-kebab slug, unquoted date, unknown author, `updated` before `date`, missing cover, empty alt, broken `/blog` and `/docs` links), an `index.mdx`, a 600 KB image and an orphan media folder each failed their test; all removed.
- 2026-11-28 (review, second builder): Cherry-picked onto newer `dev` without conflict and checked against the current spec. The post page matches "Pages" (breadcrumb, h1 and dek, one meta line, eager cover with intrinsic size, rail at 3+ `h2`s, `LinkForm` CTA, related posts) and the index matches. No ticket 01 code changed. Two reused docs pieces broke the design rules on paper and are fixed under ticket 02: the `Steps` thread (a hairline) and the accordion's cool grey fill.
