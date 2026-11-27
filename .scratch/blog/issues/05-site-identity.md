# 05 - Site identity for search and AI assistants

**What to build:** A crawler that does not run JavaScript can read, from the homepage and the pricing page, what Narriflow is and what each plan costs, and the site states its identity in structured data.

**Blocked by:** [01 - Blog system](01-blog-system.md)

**Status:** ready-for-agent

Why: assistants answer buying questions from retrievable facts. The research (2026-11-27) found product and pricing pages are the most cited own-site pages once a buyer asks about a specific product, and that major AI crawlers fetch HTML without executing JavaScript.

## Acceptance

- [ ] The homepage emits one `Organization` object (name, url, logo, and `sameAs` only for real official profiles found in the code; omit the field when there are none) and one `WebSite` object.
- [ ] The pricing page emits a `SoftwareApplication` (name, `applicationCategory: "MultimediaApplication"`, `operatingSystem: "Web"`, description) with one `Offer` per public plan, built from the plan catalog in `packages/validators/src/pricing.ts`. No ratings or reviews are emitted; none exist.
- [ ] One accurate category sentence describes Narriflow the same way in the homepage metadata description, the `Organization` description and the docs introduction. Use only capabilities that exist today. Do not change visible homepage copy.
- [ ] Verified and recorded in this ticket: the server-rendered HTML of `/` and `/pricing` (fetch with `curl` from the dev server, no JavaScript) already contains the product name, the category sentence and, on `/pricing`, each plan's name and price as text. If a fact is only rendered client-side, say which and fix it only when the fix is small; otherwise report it.
- [ ] `robots.ts` keeps allowing every crawler on public pages. Do not add a list of per-bot `Allow` rules; they are redundant.
- [ ] Unit tests cover the structured-data builders.
