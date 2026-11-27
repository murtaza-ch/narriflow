# 05 - Site identity for search and AI assistants

**What to build:** A crawler that does not run JavaScript can read, from the homepage and the pricing page, what Narriflow is and what each plan costs, and the site states its identity in structured data.

**Blocked by:** [01 - Blog system](01-blog-system.md)

**Status:** done

Why: assistants answer buying questions from retrievable facts. The research (2026-11-27) found product and pricing pages are the most cited own-site pages once a buyer asks about a specific product, and that major AI crawlers fetch HTML without executing JavaScript.

## Acceptance

- [x] The homepage emits one `Organization` object (name, url, logo, and `sameAs` only for real official profiles found in the code; omit the field when there are none) and one `WebSite` object.
- [x] The pricing page emits a `SoftwareApplication` (name, `applicationCategory: "MultimediaApplication"`, `operatingSystem: "Web"`, description) with one `Offer` per public plan, built from the plan catalog in `packages/validators/src/pricing.ts`. No ratings or reviews are emitted; none exist.
- [x] One accurate category sentence describes Narriflow the same way in the homepage metadata description, the `Organization` description and the docs introduction. Use only capabilities that exist today. Do not change visible homepage copy.
- [x] Verified and recorded in this ticket: the server-rendered HTML of `/` and `/pricing` (fetch with `curl` from the dev server, no JavaScript) already contains the product name, the category sentence and, on `/pricing`, each plan's name and price as text. If a fact is only rendered client-side, say which and fix it only when the fix is small; otherwise report it.
- [x] `robots.ts` keeps allowing every crawler on public pages. Do not add a list of per-bot `Allow` rules; they are redundant.
- [x] Unit tests cover the structured-data builders.

## Comments

- 2026-11-28 (implementation): `siteIdentityJsonLd()` (Organization + WebSite) on the homepage and `softwareApplicationJsonLd()` on `/pricing`, in `lib/structured-data.ts`, tested in `lib/structured-data.test.ts`. The Organization has no `sameAs`: the code links no official social profile. One Offer per plan in `PRICING_TIER_ORDER` at its catalog monthly price, with a `UnitPriceSpecification` (`unitText: "month"`); no ratings or reviews.
- Category sentence (`SITE_DESCRIPTION`): "Narriflow is an AI video clipping tool that turns long videos into short, captioned clips, scores each one, and helps you edit, export and publish them." It is the homepage meta description, the Organization, WebSite and SoftwareApplication description, and the docs introduction's description (a test fails if the docs drift). Visible homepage copy is unchanged.
- Server HTML check (curl against `next dev`, no JavaScript, 2026-11-28): `/` contains "Narriflow", the sentence in `<meta name="description">` and the JSON-LD, and the homepage pricing section's plan names and prices as text (Free $0, Creator $15, Pro $29, Business $49 a month). `/pricing` contains "Narriflow", the sentence in the JSON-LD, and every plan name with its monthly and annual price as text (Creator $15/mo or $144/yr, Pro $29/mo or $276/yr, Business $49/mo or $468/yr, Free $0). Nothing needed a client-side fix. The sentence is not in visible copy on either page, because the ticket forbids changing it.
- `robots.ts` is unchanged (allows every crawler on public pages, lists both sitemaps).
