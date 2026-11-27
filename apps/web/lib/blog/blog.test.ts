import { describe, expect, test } from "bun:test";
import { absoluteUrl } from "@/lib/docs/site";
import { sitemapEntries } from "@/lib/sitemap";
import { blogPostingJsonLd, breadcrumbJsonLd, serializeJsonLd } from "@/lib/structured-data";
import { BLOG_AUTHORS, type BlogAuthor, blogAuthor } from "./authors";
import { type BlogPostMeta, bodyRendersVideo, formatDay, relatedPosts, visiblePosts } from "./posts";
import { rssXml } from "./rss";

function post(slug: string, overrides: Partial<BlogPostMeta> = {}): BlogPostMeta {
  return {
    slug,
    url: `/blog/${slug}`,
    title: `Title of ${slug}`,
    description: `A description of ${slug} that is long enough to pass the schema's seventy character floor.`,
    date: "2026-11-01",
    author: "narriflow",
    category: "guides",
    cover: { src: `/blog/${slug}/cover.jpg`, alt: `Cover of ${slug}` },
    draft: false,
    ...overrides,
  };
}

/** Every string anywhere in a JSON value. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

describe("visiblePosts", () => {
  const posts = [post("old", { date: "2026-01-01" }), post("draft", { date: "2026-12-01", draft: true }), post("new", { date: "2026-11-01" })];

  test("drops drafts in production and sorts newest first", () => {
    expect(visiblePosts(posts, true).map((p) => p.slug)).toEqual(["new", "old"]);
  });

  test("keeps drafts in development", () => {
    expect(visiblePosts(posts, false).map((p) => p.slug)).toEqual(["draft", "new", "old"]);
  });
});

describe("relatedPosts", () => {
  const posts = [
    post("a", { category: "product" }),
    post("b", { category: "guides" }),
    post("c", { category: "product" }),
    post("d", { category: "data" }),
    post("e", { category: "product" }),
  ];

  test("puts the same category first, then the newest, up to three, never itself", () => {
    expect(relatedPosts(posts[0]!, posts).map((p) => p.slug)).toEqual(["c", "e", "b"]);
  });

  test("is empty when the post is alone", () => {
    expect(relatedPosts(posts[0]!, [posts[0]!])).toEqual([]);
  });
});

describe("formatDay", () => {
  test("formats a frontmatter day in UTC", () => {
    expect(formatDay("2026-11-27")).toBe("November 27, 2026");
  });
});

describe("blogPostingJsonLd", () => {
  const author = BLOG_AUTHORS.narriflow;

  test("carries the page's own data and no dateModified or video unless set", () => {
    const data = blogPostingJsonLd(post("hello"), author, "Some text.");
    expect(data).toMatchObject({
      "@type": "BlogPosting",
      headline: "Title of hello",
      image: [absoluteUrl("/blog/hello/cover.jpg")],
      datePublished: "2026-11-01T00:00:00Z",
      author: { "@type": "Organization", name: "Narriflow" },
      mainEntityOfPage: { "@type": "WebPage", "@id": absoluteUrl("/blog/hello") },
    });
    expect(data).not.toHaveProperty("dateModified");
    expect(data).not.toHaveProperty("video");
  });

  test("adds dateModified, a Person author and a VideoObject when the post has them", () => {
    const person: BlogAuthor = { kind: "person", name: "Sam Example", role: "Editor", url: "https://example.com/sam" };
    const data = blogPostingJsonLd(
      post("clip", {
        updated: "2026-11-20",
        video: { title: "The clip", description: "A clip.", thumbnail: "/blog/clip/poster.jpg", uploadDate: "2026-11-02", src: "/blog/clip/clip.mp4" },
      }),
      person,
      '<Video src="/blog/clip/clip.mp4" poster="/blog/clip/poster.jpg" width={400} height={500} />',
    );
    expect(data).toMatchObject({
      dateModified: "2026-11-20T00:00:00Z",
      author: { "@type": "Person", name: "Sam Example", url: "https://example.com/sam" },
      video: {
        "@type": "VideoObject",
        name: "The clip",
        thumbnailUrl: absoluteUrl("/blog/clip/poster.jpg"),
        uploadDate: "2026-11-02T00:00:00Z",
        contentUrl: absoluteUrl("/blog/clip/clip.mp4"),
      },
    });
    expect(data.video).not.toHaveProperty("embedUrl");
  });

  test("points a YouTube video at its embed URL", () => {
    const data = blogPostingJsonLd(
      post("yt", { video: { title: "T", description: "D", thumbnail: "/blog/yt/poster.jpg", uploadDate: "2026-11-02", youtubeId: "dQw4w9WgXcQ" } }),
      author,
      '<YouTube id="dQw4w9WgXcQ" title="T" />',
    );
    expect(data.video).toMatchObject({ embedUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ" });
    expect(data.video).not.toHaveProperty("contentUrl");
  });

  test("leaves out the VideoObject when the body does not render that video", () => {
    const withVideo = post("gone", { video: { title: "T", description: "D", thumbnail: "/blog/gone/poster.jpg", uploadDate: "2026-11-02", src: "/blog/gone/clip.mp4" } });
    expect(blogPostingJsonLd(withVideo, author, "No video here.")).not.toHaveProperty("video");
    expect(blogPostingJsonLd(withVideo, author, '<Video src="/blog/gone/other.mp4" poster="/p.jpg" />')).not.toHaveProperty("video");
  });

  test("never emits an empty string", () => {
    const data = blogPostingJsonLd(post("x", { description: "" }), author, "");
    expect(strings(data)).not.toContain("");
    expect(data).not.toHaveProperty("description");
  });
});

describe("bodyRendersVideo", () => {
  const video = { title: "T", description: "D", thumbnail: "/t.jpg", uploadDate: "2026-11-02" };

  test("matches a Video by src and a YouTube by id, nothing else", () => {
    const body = 'Text.\n\n<Video src="/blog/a/clip.mp4" poster="/blog/a/p.webp" loop width={400} height={500} />\n\n<YouTube id="abc123" title="Talk" />';
    expect(bodyRendersVideo(body, { ...video, src: "/blog/a/clip.mp4" })).toBe(true);
    expect(bodyRendersVideo(body, { ...video, youtubeId: "abc123" })).toBe(true);
    expect(bodyRendersVideo(body, { ...video, src: "/blog/a/other.mp4" })).toBe(false);
    expect(bodyRendersVideo(body, { ...video, youtubeId: "zzz" })).toBe(false);
    expect(bodyRendersVideo('<Figure src="/blog/a/clip.mp4" alt="x" />', { ...video, src: "/blog/a/clip.mp4" })).toBe(false);
  });
});

describe("blogAuthor", () => {
  test("finds registered authors and nothing inherited", () => {
    expect(blogAuthor("narriflow")).toEqual(BLOG_AUTHORS.narriflow);
    expect(blogAuthor("constructor")).toBeUndefined();
    expect(blogAuthor("toString")).toBeUndefined();
  });
});

describe("breadcrumbJsonLd", () => {
  test("numbers the visible crumbs with absolute URLs", () => {
    expect(breadcrumbJsonLd([{ name: "Home", href: "/" }, { name: "Blog", href: "/blog" }])).toEqual({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
        { "@type": "ListItem", position: 2, name: "Blog", item: absoluteUrl("/blog") },
      ],
    });
  });
});

describe("serializeJsonLd", () => {
  test("escapes < so a value cannot close the script tag", () => {
    const out = serializeJsonLd({ headline: "</script><script>alert(1)</script>" });
    expect(out).not.toContain("<");
    expect(JSON.parse(out)).toEqual({ headline: "</script><script>alert(1)</script>" });
  });
});

describe("sitemapEntries", () => {
  test("lists the public pages without lastModified and each post with its last change", () => {
    const entries = sitemapEntries([post("a", { date: "2026-11-01" }), post("b", { date: "2026-10-01", updated: "2026-11-15" })]);
    expect(entries.slice(0, 6)).toEqual(["/", "/pricing", "/privacy", "/terms", "/connector", "/blog"].map((path) => ({ url: absoluteUrl(path) })));
    expect(entries.slice(6)).toEqual([
      { url: absoluteUrl("/blog/a"), lastModified: "2026-11-01T00:00:00Z" },
      { url: absoluteUrl("/blog/b"), lastModified: "2026-11-15T00:00:00Z" },
    ]);
  });
});

describe("rssXml", () => {
  test("escapes text and uses absolute canonical links", () => {
    const xml = rssXml([post("tags", { title: `Captions <b> & "quotes"`, description: "Less < more & 'single' quotes, long enough to read like a description." })]);
    expect(xml).toContain("<title>Captions &lt;b&gt; &amp; &quot;quotes&quot;</title>");
    expect(xml).toContain("Less &lt; more &amp; &apos;single&apos;");
    expect(xml).toContain(`<link>${absoluteUrl("/blog/tags")}</link>`);
    expect(xml).toContain(`<guid isPermaLink="true">${absoluteUrl("/blog/tags")}</guid>`);
    expect(xml).toContain("<pubDate>Sun, 01 Nov 2026 00:00:00 GMT</pubDate>");
  });

  test("dates lastBuildDate from the latest publication or update in the feed", () => {
    const xml = rssXml([post("new", { date: "2026-11-20" }), post("old", { date: "2026-10-01", updated: "2026-11-25" })]);
    expect(xml).toContain("<lastBuildDate>Wed, 25 Nov 2026 00:00:00 GMT</lastBuildDate>");
  });

  test("keeps the newest 30 posts and renders an empty feed", () => {
    const many = Array.from({ length: 35 }, (_, i) => post(`p${i}`));
    expect(rssXml(many).match(/<item>/g)).toHaveLength(30);
    expect(rssXml([])).not.toContain("<item>");
    expect(rssXml([])).toContain("</channel>");
  });
});
