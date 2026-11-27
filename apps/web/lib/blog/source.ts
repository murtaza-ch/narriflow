import { loader } from "fumadocs-core/source";
import { defineCollections } from "fumadocs-mdx/macro";
import { blogFrontmatterSchema } from "@narriflow/validators/blog-frontmatter";
import { visiblePosts } from "./posts";

// Posts are `content/blog/<slug>.mdx`. `facts/` and other subfolders are notes, not posts.
// No collection-level mdxOptions: the global preset in source.config.ts (headings, TOC, Shiki) applies.
const blog = defineCollections({
  type: "doc",
  dir: "content/blog",
  files: ["*.mdx"],
  schema: blogFrontmatterSchema,
});

const blogSource = loader({ baseUrl: "/blog", source: blog.toFumadocsSource() });

function toPost(page: ReturnType<typeof blogSource.getPages>[number]) {
  return { ...page.data, slug: page.slugs.join("/"), url: page.url };
}

export type BlogPost = ReturnType<typeof toPost>;

/**
 * The one way to read posts: the index, post route, static params, metadata, sitemap
 * and feed all come through here. Newest first; drafts only in development.
 */
export function publishedPosts(): BlogPost[] {
  return visiblePosts(blogSource.getPages().map(toPost), process.env.NODE_ENV === "production");
}

export function publishedPost(slug: string): BlogPost | undefined {
  return publishedPosts().find((post) => post.slug === slug);
}
