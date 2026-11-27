import type { BlogFrontmatter } from "@narriflow/validators/blog-frontmatter";

/** A post's frontmatter plus where it lives. The pure helpers here never touch the MDX collection. */
export type BlogPostMeta = BlogFrontmatter & { slug: string; url: string };

type Dated = Pick<BlogPostMeta, "slug" | "date" | "draft">;

/** Newest first; drafts only outside production. */
export function visiblePosts<T extends Dated>(posts: readonly T[], production: boolean): T[] {
  return posts
    .filter((post) => !(production && post.draft))
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

/** Up to `limit` other posts: the same category first, then the newest. `posts` is newest first. */
export function relatedPosts<T extends Pick<BlogPostMeta, "slug" | "category">>(post: T, posts: readonly T[], limit = 3): T[] {
  const others = posts.filter((other) => other.slug !== post.slug);
  return [...others.filter((other) => other.category === post.category), ...others.filter((other) => other.category !== post.category)].slice(0, limit);
}

export function lastModified(post: Pick<BlogPostMeta, "date" | "updated">): string {
  return post.updated ?? post.date;
}

/** A frontmatter day as an ISO 8601 instant with a time zone. */
export function isoInstant(day: string): string {
  return `${day}T00:00:00Z`;
}

const DAY_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

/** `2026-11-27` → `November 27, 2026`. */
export function formatDay(day: string): string {
  return DAY_FORMAT.format(new Date(isoInstant(day)));
}

/** Every JSX tag of one component in MDX source, e.g. all `<Video ... />` tags. */
function tags(source: string, component: string): string[] {
  return [...source.matchAll(new RegExp(`<${component}\\b[^>]*>`, "g"))].map((match) => match[0]);
}

const stringAttribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/**
 * Whether the post body renders its frontmatter `video`: a `<Video>` with the same
 * `src` or a `<YouTube>` with the same `id`. `VideoObject` is emitted only then.
 */
export function bodyRendersVideo(source: string, video: NonNullable<BlogPostMeta["video"]>): boolean {
  const { src, youtubeId } = video;
  return (
    (src !== undefined && tags(source, "Video").some((tag) => stringAttribute(tag, "src") === src)) ||
    (youtubeId !== undefined && tags(source, "YouTube").some((tag) => stringAttribute(tag, "id") === youtubeId))
  );
}
