import { rssXml } from "@/lib/blog/rss";
import { publishedPosts } from "@/lib/blog/source";

export const dynamic = "force-static";

export function GET() {
  return new Response(rssXml(publishedPosts()), { headers: { "content-type": "application/rss+xml; charset=utf-8" } });
}
