import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { frontmatter } from "fumadocs-core/content/md/frontmatter";
import { blogFrontmatterSchema } from "@narriflow/validators/blog-frontmatter";
import { apiOperations } from "@/lib/docs/openapi";
import { blogAuthor } from "./authors";
import { bodyRendersVideo } from "./posts";

/**
 * Guards every post the way the build would see it. The fumadocs macro throws in a
 * plain Bun test, so this reads the files and parses frontmatter with fumadocs' own parser.
 */
const WEB = join(import.meta.dir, "../..");
const BLOG = join(WEB, "content/blog");
const DOCS = join(WEB, "content/docs");
const PUBLIC = join(WEB, "public");
const MEDIA = join(PUBLIC, "blog");

const KB = 1024;
const BUDGETS: Record<string, number> = {
  ".jpg": 500 * KB,
  ".jpeg": 500 * KB,
  ".png": 500 * KB,
  ".webp": 500 * KB,
  ".avif": 500 * KB,
  ".mp4": 4 * KB * KB,
  ".webm": 4 * KB * KB,
};

const files = readdirSync(BLOG).filter((name) => name.endsWith(".mdx"));
const posts = files.map((name) => {
  const source = readFileSync(join(BLOG, name), "utf8");
  const parsed = frontmatter(source);
  return { name, slug: name.slice(0, -".mdx".length), source, body: parsed.content, data: parsed.data, result: blogFrontmatterSchema.safeParse(parsed.data) };
});
const drafts = new Set(posts.filter((post) => post.result.success && post.result.data.draft).map((post) => post.slug));

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const docsHrefs = new Set([
  ...walk(DOCS)
    .filter((path) => path.endsWith(".mdx"))
    .map((path) => `/docs/${relative(DOCS, path).slice(0, -".mdx".length)}`.replace(/\/index$/, "").replace(/^\/docs\/index$/, "/docs")),
  ...apiOperations.map((operation) => operation.href),
]);

/** A site path without its query or hash, or nothing for external, protocol-relative and media hrefs. */
function pagePath(href: string): string | undefined {
  if (!href.startsWith("/") || href.startsWith("//")) return undefined;
  const path = href.replace(/[?#].*$/, "");
  return path !== "" && extname(path) === "" ? path : undefined;
}

/** Every page path the post links to, in Markdown links and JSX `href`s (media files are checked separately). */
function internalLinks(body: string): string[] {
  const markdown = [...body.matchAll(/\]\((\/[^)\s]*)\)/g)].map((match) => match[1]!);
  const jsx = [...body.matchAll(/\bhref=["'](\/[^"']*)["']/g)].map((match) => match[1]!);
  return [...markdown, ...jsx].flatMap((href) => pagePath(href) ?? []);
}

/** A `/blog/...` or `/docs/...` path that doesn't resolve, as `from` (a post slug) would see it. Other site pages pass. */
function isBroken(href: string, from: string): boolean {
  const blog = /^\/blog\/([^/]+)$/.exec(href);
  if (blog) return !existsSync(join(BLOG, `${blog[1]}.mdx`)) || (drafts.has(blog[1]!) && !drafts.has(from));
  if (href === "/docs" || href.startsWith("/docs/")) return !docsHrefs.has(href);
  return false;
}

/** A JSX attribute's string or number value: `width={720}` or `alt="..."`. */
function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}=(?:"([^"]*)"|\\{(\\d+)\\})`).exec(tag);
  return (match?.[1] ?? match?.[2])?.trim() || undefined;
}

const isClip = (src: string | undefined) => src !== undefined && /\.(?:mp4|webm)$/i.test(src);

/** Every site media path the post mentions, in frontmatter, Markdown or JSX (`/blog/<slug>/clip.mp4`). */
function mediaPaths(source: string): string[] {
  return [...source.matchAll(/(?<=["'(\s])\/(?!\/)[\w./-]+\.(?:jpe?g|png|webp|avif|gif|mp4|webm)\b/gi)].map((match) => match[0]);
}

describe("blog content", () => {
  test("has no index.mdx (the loader would make it the collection root)", () => {
    expect(existsSync(join(BLOG, "index.mdx"))).toBe(false);
  });

  for (const post of posts) {
    describe(post.name, () => {
      test("frontmatter is valid", () => {
        expect(post.result.error?.issues ?? []).toEqual([]);
      });

      test("slug is kebab-case", () => {
        expect(post.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      });

      test("author is in the registry", () => {
        expect(blogAuthor(String(post.data.author))).toBeDefined();
      });

      test("cover lives with the post", () => {
        const cover = post.result.data?.cover.src ?? "";
        expect(cover.startsWith(`/blog/${post.slug}/`)).toBe(true);
      });

      test("every referenced media file exists", () => {
        const missing = mediaPaths(post.source).filter((path) => !existsSync(join(PUBLIC, path)));
        expect(missing).toEqual([]);
      });

      test("uses <Figure> for images, not Markdown image syntax (which carries no dimensions)", () => {
        expect([...post.body.matchAll(/!\[[^\]]*\]\([^)]*\)/g)].map((match) => match[0])).toEqual([]);
      });

      test("every image has alt text", () => {
        const tags = [...post.body.matchAll(/<(?:Figure|img)\b[^>]*>/g)].map((match) => match[0]).filter((tag) => !/\balt=(?:"[^"\s][^"]*"|'[^'\s][^']*'|\{)/.test(tag));
        const compares = [...post.body.matchAll(/<Compare\b[^>]*>/g)].map((match) => match[0]).filter((tag) => !/\baAlt="[^"\s]/.test(tag) || !/\bbAlt="[^"\s]/.test(tag));
        expect([...tags, ...compares]).toEqual([]);
      });

      test("media components state their size, and clips their poster", () => {
        const bad = [...post.body.matchAll(/<(Figure|Video|Compare)\b[^>]*>/g)]
          .filter(([tag, name]) => {
            const value = (key: string) => attribute(tag, key);
            if (!value("width") || !value("height")) return true;
            if (name === "Video") return !value("poster");
            if (name === "Compare") return ["a", "b"].some((side) => isClip(value(side)) && !value(`${side}Poster`));
            return false;
          })
          .map(([tag]) => tag);
        expect(bad).toEqual([]);
      });

      test("internal links resolve", () => {
        expect(internalLinks(post.body).filter((href) => isBroken(href, post.slug))).toEqual([]);
      });

      test("the end-of-post cta links to a page that resolves", () => {
        const href = post.result.data?.cta?.href;
        const path = href === undefined ? undefined : pagePath(href);
        expect(path !== undefined && isBroken(path, post.slug) ? [href] : []).toEqual([]);
      });

      test("the frontmatter video is rendered in the body", () => {
        const video = post.result.data?.video;
        expect(video === undefined || bodyRendersVideo(post.body, video)).toBe(true);
      });
    });
  }
});

describe("blog media", () => {
  const media = walk(MEDIA);

  test("is under budget: 500 KB per image, 4 MB per video, nothing else", () => {
    const over = media.filter((path) => {
      const budget = BUDGETS[extname(path).toLowerCase()];
      return budget === undefined || statSync(path).size > budget;
    });
    expect(over.map((path) => relative(PUBLIC, path))).toEqual([]);
  });

  test("every folder belongs to a post", () => {
    const folders = existsSync(MEDIA) ? readdirSync(MEDIA).filter((name) => statSync(join(MEDIA, name)).isDirectory()) : [];
    expect(folders.filter((name) => !existsSync(join(BLOG, `${name}.mdx`)))).toEqual([]);
  });
});
