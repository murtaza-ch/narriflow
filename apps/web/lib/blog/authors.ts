import { absoluteUrl } from "@/lib/docs/site";

/**
 * Who a post is by, keyed by the id in its `author` frontmatter. Add a person only
 * with their real name, role and profile; never invent one.
 */
export type BlogAuthor =
  | { kind: "organization"; name: string; url: string }
  | { kind: "person"; name: string; role: string; url: string; avatar?: string };

export const BLOG_AUTHORS = {
  narriflow: { kind: "organization", name: "Narriflow", url: absoluteUrl("/") },
} as const satisfies Record<string, BlogAuthor>;

/** Own keys only: `constructor` and other inherited names are not authors. */
export function blogAuthor(id: string): BlogAuthor | undefined {
  return Object.hasOwn(BLOG_AUTHORS, id) ? (BLOG_AUTHORS as Record<string, BlogAuthor>)[id] : undefined;
}
