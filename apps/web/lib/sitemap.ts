import type { MetadataRoute } from "next";
import { type BlogPostMeta, isoInstant, lastModified } from "./blog/posts";
import { absoluteUrl } from "./docs/site";

/** Public marketing pages. They carry no lastModified: nothing records when they truly changed. */
const PAGES = ["/", "/pricing", "/privacy", "/terms", "/connector", "/blog"] as const;

/** The root sitemap: the public pages and every published post. Docs keep their own at /docs/sitemap.xml. */
export function sitemapEntries(posts: readonly Pick<BlogPostMeta, "url" | "date" | "updated">[]): MetadataRoute.Sitemap {
  return [
    ...PAGES.map((path) => ({ url: absoluteUrl(path) })),
    ...posts.map((post) => ({ url: absoluteUrl(post.url), lastModified: isoInstant(lastModified(post)) })),
  ];
}
