<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Web app rules

- This is a client of the API: no database, storage, billing or provider access, and no Server Actions. Route handlers serve only docs and blog content. `bun run check:web-split` enforces this.
- Read and write data through `@narriflow/api-client/<domain>`. The browser calls the API origin directly with a Clerk Bearer token and an `X-Workspace-Id` hint; there is no cookie auth and no rewrite.
- Clerk here is `@clerk/nextjs` v6, which Clerk calls "Core 2". In the `clerk-custom-ui` skill use the `core-2/` files; `<Show>` and `core-3/` do not apply.
- Docs: pages in `content/docs/**.mdx`, navigation in `lib/docs/navigation.ts`. Write the API origin as `https://api.narriflow.example`; the build replaces it. In-app links to docs go through `lib/docs-url.ts`. The API reference renders from the generated OpenAPI document, so change the API schema, not the page.
- Blog: posts in `content/blog/<slug>.mdx`, read only through `lib/blog/source.ts`. Follow `docs/agents/blog.md`.
