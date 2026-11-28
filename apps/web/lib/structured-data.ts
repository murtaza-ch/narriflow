import { PLAN_CATALOG, PRICING_TIER_ORDER, type PlanDefinition } from "@narriflow/validators";
import type { BlogAuthor } from "./blog/authors";
import { type BlogPostMeta, bodyRendersVideo, isoInstant } from "./blog/posts";
import { absoluteUrl } from "./docs/site";

/**
 * schema.org objects for the public pages, built from the same data each page shows.
 * Empty strings and missing values are dropped, never emitted.
 */
type JsonLd = { [key: string]: unknown };

function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(compact).filter((item) => item !== undefined && item !== "") as T;
  if (value && typeof value === "object") {
    const out: JsonLd = {};
    for (const [key, item] of Object.entries(value)) {
      const kept = compact(item);
      if (kept === undefined || kept === "" || (Array.isArray(kept) && kept.length === 0)) continue;
      out[key] = kept;
    }
    return out as T;
  }
  return value;
}

/** `JSON.stringify` with `<` escaped, so a value can't close the script tag (Next JSON-LD guide). */
export function serializeJsonLd(data: JsonLd | JsonLd[]): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export const SITE_NAME = "Narriflow";

/**
 * The one category sentence: the homepage meta description, the Organization and the
 * pricing page's SoftwareApplication use it, and the docs introduction's description
 * must match it (structured-data.test.ts). Name only what exists today.
 */
export const SITE_DESCRIPTION =
  "Narriflow is an AI video clipping tool that turns long videos into short, captioned clips, scores each one, and helps you edit, export and publish them.";

/** Narriflow as an Organization. No `sameAs`: add an official profile only once one exists. */
function organization(): JsonLd {
  return { "@type": "Organization", name: SITE_NAME, url: absoluteUrl("/"), logo: { "@type": "ImageObject", url: absoluteUrl("/icon.svg") } };
}

/** The homepage's site identity: who Narriflow is, and the site itself. */
export function siteIdentityJsonLd(): JsonLd[] {
  return [
    compact({ "@context": "https://schema.org", ...organization(), description: SITE_DESCRIPTION }),
    compact({ "@context": "https://schema.org", "@type": "WebSite", name: SITE_NAME, url: absoluteUrl("/"), description: SITE_DESCRIPTION }),
  ];
}

/** USD cents as a schema.org price: `1900` → `"19.00"`. */
function usd(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** The pricing page: the app with one monthly Offer per public plan, from the plan catalog. No ratings: none exist. */
export function softwareApplicationJsonLd(plans: readonly PlanDefinition[] = PRICING_TIER_ORDER.map((tier) => PLAN_CATALOG[tier])): JsonLd {
  const url = absoluteUrl("/pricing");
  return compact({
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    applicationCategory: "MultimediaApplication",
    operatingSystem: "Web",
    description: SITE_DESCRIPTION,
    url: absoluteUrl("/"),
    offers: plans.map((plan) => ({
      "@type": "Offer",
      name: plan.name,
      price: usd(plan.monthlyPriceCents),
      priceCurrency: "USD",
      priceSpecification: { "@type": "UnitPriceSpecification", price: usd(plan.monthlyPriceCents), priceCurrency: "USD", unitText: "month" },
      url,
    })),
  });
}

function author(person: BlogAuthor): JsonLd {
  return { "@type": person.kind === "person" ? "Person" : "Organization", name: person.name, url: person.url };
}

/** Absolute URL for a site path; absolute URLs pass through. */
function absolute(href: string): string {
  return href.startsWith("/") ? absoluteUrl(href) : href;
}

function videoObject(video: NonNullable<BlogPostMeta["video"]>): JsonLd {
  return {
    "@type": "VideoObject",
    name: video.title,
    description: video.description,
    thumbnailUrl: absolute(video.thumbnail),
    uploadDate: isoInstant(video.uploadDate),
    contentUrl: video.src ? absolute(video.src) : undefined,
    embedUrl: video.youtubeId ? `https://www.youtube.com/embed/${video.youtubeId}` : undefined,
  };
}

/**
 * The post as a BlogPosting. `body` is the post's MDX source: the frontmatter video
 * becomes a `VideoObject` only when the body renders it, so the markup never
 * describes a video the page doesn't show.
 */
export function blogPostingJsonLd(post: BlogPostMeta, postAuthor: BlogAuthor, body: string): JsonLd {
  const url = absoluteUrl(post.url);
  const video = post.video && bodyRendersVideo(body, post.video) ? post.video : undefined;
  return compact({
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    image: [absolute(post.cover.src)],
    datePublished: isoInstant(post.date),
    dateModified: post.updated ? isoInstant(post.updated) : undefined,
    author: author(postAuthor),
    publisher: organization(),
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    video: video ? videoObject(video) : undefined,
  });
}

/** The visible breadcrumb as a BreadcrumbList; the last crumb is the current page. */
export function breadcrumbJsonLd(crumbs: readonly { name: string; href: string }[]): JsonLd {
  return compact({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: absoluteUrl(crumb.href),
    })),
  });
}
