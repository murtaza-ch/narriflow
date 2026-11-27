import { BLOG_CATEGORY_LABELS } from "@narriflow/validators/blog-frontmatter";
import { absoluteUrl } from "@/lib/docs/site";
import { type BlogPostMeta, isoInstant, lastModified } from "./posts";

export const BLOG_TITLE = "Narriflow blog";
export const BLOG_DESCRIPTION = "Guides, product notes and tests on turning long videos into short, captioned clips.";
const FEED_SIZE = 30;

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "apos" }[char]};`);
}

const rfc822 = (day: string) => new Date(isoInstant(day)).toUTCString();

/** RSS 2.0 for the newest posts. `posts` is newest first, as `publishedPosts()` returns it. */
export function rssXml(posts: readonly BlogPostMeta[]): string {
  const feed = posts.slice(0, FEED_SIZE);
  const items = feed.map((post) => {
    const link = escapeXml(absoluteUrl(post.url));
    return [
      "    <item>",
      `      <title>${escapeXml(post.title)}</title>`,
      `      <link>${link}</link>`,
      `      <guid isPermaLink="true">${link}</guid>`,
      `      <pubDate>${rfc822(post.date)}</pubDate>`,
      `      <description>${escapeXml(post.description)}</description>`,
      `      <category>${escapeXml(BLOG_CATEGORY_LABELS[post.category])}</category>`,
      "    </item>",
    ].join("\n");
  });
  // The feed changed last when its most recently published or updated post did.
  const lastBuild = feed.map(lastModified).sort().at(-1);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(BLOG_TITLE)}</title>`,
    `    <link>${escapeXml(absoluteUrl("/blog"))}</link>`,
    `    <description>${escapeXml(BLOG_DESCRIPTION)}</description>`,
    "    <language>en</language>",
    `    <atom:link href="${escapeXml(absoluteUrl("/blog/rss.xml"))}" rel="self" type="application/rss+xml"/>`,
    ...(lastBuild ? [`    <lastBuildDate>${rfc822(lastBuild)}</lastBuildDate>`] : []),
    ...items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}
