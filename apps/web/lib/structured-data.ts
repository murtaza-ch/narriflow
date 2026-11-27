import type { BlogAuthor } from "./blog/authors";
import { type BlogPostMeta, isoInstant } from "./blog/posts";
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

/** Narriflow as publisher; the full Organization object lives on the homepage. */
function publisher(): JsonLd {
  return { "@type": "Organization", name: SITE_NAME, url: absoluteUrl("/"), logo: { "@type": "ImageObject", url: absoluteUrl("/icon.svg") } };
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

export function blogPostingJsonLd(post: BlogPostMeta, postAuthor: BlogAuthor): JsonLd {
  const url = absoluteUrl(post.url);
  return compact({
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    image: [absolute(post.cover.src)],
    datePublished: isoInstant(post.date),
    dateModified: post.updated ? isoInstant(post.updated) : undefined,
    author: author(postAuthor),
    publisher: publisher(),
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    video: post.video ? videoObject(post.video) : undefined,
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
