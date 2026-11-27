# Repo map for the blog (Sol exploration, 2026-11-27)

Paths are relative to the repo root. Verify line-level details in the code; this is a map, not a contract.

## MDX pipeline

- `apps/web/lib/docs/source.ts` declares the docs collection with `defineDocs` from `fumadocs-mdx/macro` and `loader({ baseUrl: "/docs", ... })`.
- `apps/web/next.config.ts` ends with `createMDX()(nextConfig as never)`. The macro loader matches `**/*.ts`, so a second collection needs no config change.
- Blog: `defineCollections({ type: "doc", dir: "content/blog", files: ["*.mdx"], schema })` then `loader({ baseUrl: "/blog", source: blog.toFumadocsSource() })`. Fumadocs has a blog example in its macro docs.
- `apps/web/source.config.ts` `mdxOptions` are global: the blog inherits the API-origin remark plugin (it rewrites the literal `https://api.narriflow.example`), Shiki and Mintlify fence-meta parsing. Harmless. Setting collection-level `mdxOptions` would replace the preset; leave it unset.
- Zod: docs import `z` from `"zod"` (4.6.7, the same copy fumadocs-core resolves). Use a standalone `z.object`; `z.iso.date()` for dates.
- `.source` is generated and gitignored. The macro's raw functions throw when imported in a plain Bun test.
- The loader treats `index.mdx` as the collection root.

## Docs pieces worth reusing

- Component map: `apps/web/app/(docs)/_components/mdx/index.tsx`. Generic: anchored headings (`heading.tsx`), `CodeBlock`, callouts, `ZoomImage`/`Frame`, `Table`, `Step`/`Steps`, `Card`/`CardGroup`, `Accordion`/`AccordionGroup`, link `A` (`link.tsx`, root-relative URLs go through `next/link`).
- `DocsProse` (`mdx/prose.tsx`) is a standalone typography wrapper (15 px / 1.7 by default).
- TOC: `app/(docs)/_components/page/toc.tsx` takes only `items`; its scroll-spy follows the headings' `scrollMarginTop`.
- Docs-bound, do not reuse: `DocPage`, the Copy Page header, `ParamField`, `ResponseField`, `Expandable`, the endpoint renderer.
- `apps/web/lib/docs/site.ts` `absoluteUrl(href)` works for any site path (`NEXT_PUBLIC_APP_URL`, localhost fallback).
- The docs OG handler (`app/(docs)/docs-og`) exists because of a catch-all limitation. The blog's scalar `[slug]` route can use the cover as its OG image, with the root `/opengraph-image` as fallback.

## Homepage shell

- `apps/web/app/(home)/_components/landing.css`: `.lx` scope with `--lx-paper`, `--lx-ink`, `--lx-card-light`, `--lx-blue`, `--lx-yellow`, `--lx-header-h: 76px`, `--lx-serif` (Newsreader, `fonts.ts`), `--lx-sans` (Geist), `--lx-mono`. Resets for lists and links live near the top; scope them so prose survives.
- `nav.tsx`: fixed capsule, transparent over paper then dark glass after scroll. Its active lens tracks homepage section ids and it intercepts same-page hash links for smooth scrolling. The blog needs cross-page links (`/#product`) and a current "Blog" item.
- `landing-shell.tsx` starts Lenis, ScrollTrigger and reveal observers. The blog does not need it; a plain wrapper is enough.
- Footer: `Footer` in `closing.tsx` (already links to `/blog`); `ending.tsx` supplies its animated `FootageMark` and `RewindButton`, which fall back to native scrolling outside `LandingShell`.
- Root layout (`apps/web/app/layout.tsx`): `metadataBase` from `NEXT_PUBLIC_APP_URL`, title template `%s · Narriflow`, colour mode defaults to dark, Archivo loaded as `--font-display`.

## Guards

- `scripts/check-web-backend-imports.ts`: `ALLOWED_ROUTE_HANDLERS` is an exact allowlist of `route.*` files in web. A new `route.ts` fails `bun run check:web-split` unless listed. Next metadata files (`sitemap.ts`, `robots.ts`, `opengraph-image.tsx`) are fine.
- `apps/web/proxy.ts`: Clerk protects a list of app paths; `/blog` is public. The matcher skips common asset extensions such as `.jpg` and `.png`, but `.webp`, `.xml` and extensionless paths still pass through the proxy.
- `apps/web/next.config.ts`: enforced CSP is `frame-ancestors 'none'`; `img-src`, `media-src`, `frame-src` are report-only. `images.remotePatterns` allows only `i.ytimg.com` and `img.youtube.com`. Tests in `apps/web/next-config-csp.test.ts`.
- `apps/web/lib/docs/navigation.ts` throws at import when a docs page is unlisted; the blog collection must stay separate from the docs source.
- Biome bans backend imports in `apps/web` and enforces accessibility rules; raw `<img>` is allowed.
- No JSON-LD exists anywhere in web today. Use the Next JSON-LD guide pattern: `JSON.stringify(data).replace(/</g, "\\u003c")`.
- PostHog pageviews already cover new public routes.
- `apps/web/AGENTS.md` requires reading the installed Next guides (in `node_modules/next/dist/docs`) before coding.
