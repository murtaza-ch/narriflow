import type { MetadataRoute } from "next";
import { publishedPosts } from "@/lib/blog/source";
import { sitemapEntries } from "@/lib/sitemap";

export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapEntries(publishedPosts());
}
