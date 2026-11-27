import Link from "next/link";
import { BLOG_CATEGORY_LABELS } from "@narriflow/validators/blog-frontmatter";
import { type BlogPostMeta, formatDay } from "@/lib/blog/posts";

/** Category, date, and a Draft tag on drafts (only development shows them). */
export function PostMeta({ post }: { post: Pick<BlogPostMeta, "category" | "date" | "draft"> }) {
  return (
    <p className="lx-card__meta">
      {post.draft ? <span className="lx-tag">Draft</span> : null}
      <span>{BLOG_CATEGORY_LABELS[post.category]}</span>
      <span aria-hidden="true">·</span>
      <time dateTime={post.date}>{formatDay(post.date)}</time>
    </p>
  );
}

/**
 * One post as one ordinary link: cover, title, the description on the featured card,
 * then category and date under it (no eyebrow above the title).
 */
export function PostCard({ post, featured = false }: { post: BlogPostMeta; featured?: boolean }) {
  return (
    <Link href={post.url} className={featured ? "lx-card lx-card--featured" : "lx-card"}>
      <img
        className="lx-card__cover"
        src={post.cover.src}
        alt={post.cover.alt}
        width={1600}
        height={900}
        loading={featured ? "eager" : "lazy"}
        fetchPriority={featured ? "high" : undefined}
        decoding="async"
      />
      <div className="lx-card__text">
        <h2 className="lx-serif lx-card__title">{post.title}</h2>
        {featured ? <p className="lx-card__dek">{post.description}</p> : null}
        <PostMeta post={post} />
      </div>
    </Link>
  );
}
