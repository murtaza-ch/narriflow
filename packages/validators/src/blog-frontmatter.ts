import { z } from "zod";

/**
 * Frontmatter of a blog post (`apps/web/content/blog/<slug>.mdx`). A standalone
 * object on the docs' zod copy: extending fumadocs' `pageSchema` pulled in a second
 * zod and ran `tsc` out of memory.
 */
export const BLOG_CATEGORIES = ["guides", "comparisons", "product", "data"] as const;
export type BlogCategory = (typeof BLOG_CATEGORIES)[number];

export const BLOG_CATEGORY_LABELS: Record<BlogCategory, string> = {
  guides: "Guides",
  comparisons: "Comparisons",
  product: "Product",
  data: "Data",
};

const text = z.string().trim().min(1);
const day = z.iso.date();
/** A site path (`/blog/x`) or an absolute web URL. */
const href = z.string().regex(/^(?:\/(?!\/)|https:\/\/)/, "use a site path or an https URL");
/** Media for a post lives in `public/blog/<slug>/`. */
const blogMedia = (extensions: string) => z.string().regex(new RegExp(`^/blog/[a-z0-9-]+/[^/]+\\.(?:${extensions})$`), `use /blog/<slug>/<file>.${extensions.split("|").join(" or .")}`);

const video = z
  .strictObject({
    title: text,
    description: text,
    thumbnail: blogMedia("jpg|webp"),
    uploadDate: day,
    youtubeId: z.string().regex(/^[\w-]{11}$/).optional(),
    src: blogMedia("mp4|webm").optional(),
  })
  .refine((value) => value.youtubeId !== undefined || value.src !== undefined, "a video needs youtubeId or src");

export const blogFrontmatterSchema = z
  .strictObject({
    title: text,
    description: z.string().trim().min(70).max(160),
    date: day,
    updated: day.optional(),
    author: text,
    category: z.enum(BLOG_CATEGORIES),
    cover: z.strictObject({ src: blogMedia("jpg|webp"), alt: text }),
    draft: z.boolean().default(false),
    cta: z.strictObject({ label: text, href }).optional(),
    video: video.optional(),
  })
  .refine((value) => value.updated === undefined || value.updated >= value.date, {
    message: "updated must not be before date",
    path: ["updated"],
  });

export type BlogFrontmatter = z.output<typeof blogFrontmatterSchema>;
