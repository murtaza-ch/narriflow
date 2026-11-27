import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { planLimits } from "@narriflow/validators";
import { BLOG_CATEGORY_LABELS } from "@narriflow/validators/blog-frontmatter";
import { TableOfContents } from "@/app/(docs)/_components/page/toc";
import { JsonLd } from "@/app/_components/json-ld";
import { type BlogAuthor, blogAuthor } from "@/lib/blog/authors";
import { formatDay, isoInstant, relatedPosts } from "@/lib/blog/posts";
import { type BlogPost, publishedPost, publishedPosts } from "@/lib/blog/source";
import { blogPostingJsonLd, breadcrumbJsonLd } from "@/lib/structured-data";
import { LinkForm } from "../../_components/actions";
import { blogMdxComponents } from "../_components/mdx";
import { PostCard } from "../_components/post-card";

interface PostRouteProps {
  params: Promise<{ slug: string }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return publishedPosts().map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: PostRouteProps): Promise<Metadata> {
  const post = publishedPost((await params).slug);
  if (!post) return { title: "Post not found" };
  const image = { url: post.cover.src, alt: post.cover.alt };
  return {
    title: post.title,
    description: post.description,
    alternates: { canonical: post.url },
    openGraph: {
      type: "article",
      siteName: "Narriflow",
      title: post.title,
      description: post.description,
      url: post.url,
      publishedTime: isoInstant(post.date),
      modifiedTime: post.updated ? isoInstant(post.updated) : undefined,
      images: [image],
    },
    twitter: { card: "summary_large_image", title: post.title, description: post.description, images: [image] },
    robots: { "max-image-preview": "large" },
  };
}

function authorOf(post: BlogPost): BlogAuthor {
  const author = blogAuthor(post.author);
  // The content test rejects unknown authors; this only guards a skipped test.
  if (!author) throw new Error(`Unknown blog author "${post.author}" in ${post.slug}`);
  return author;
}

/**
 * The end-of-post next action. A `cta` to the homepage (or none) is the paste-a-link
 * form itself, so the reader can start right there; any other `cta` is a link.
 */
function PostCta({ cta }: { cta: BlogPost["cta"] }) {
  if (cta && cta.href !== "/") {
    return (
      <aside className="lx-post__cta">
        <Link href={cta.href} className="lx-serif lx-post__cta-link">
          {cta.label}
          <span aria-hidden="true"> →</span>
        </Link>
      </aside>
    );
  }
  const freeCredits = planLimits("free").monthlyCredits;
  return (
    <aside className="lx-post__cta" aria-labelledby="post-cta">
      <h2 id="post-cta" className="lx-serif">
        {cta?.label ?? "Try Narriflow free"}
      </h2>
      <LinkForm hint={`${freeCredits} free credits every month, one per minute of video.`} />
    </aside>
  );
}

export default async function BlogPostPage({ params }: PostRouteProps) {
  const post = publishedPost((await params).slug);
  if (!post) notFound();
  const author = authorOf(post);
  const MDX = post.body;
  const related = relatedPosts(post, publishedPosts());
  const crumbs = [
    { name: "Home", href: "/" },
    { name: "Blog", href: "/blog" },
    { name: post.title, href: post.url },
  ];
  // The rail lists sections only; h3s (the FAQ questions) stay in the article.
  const toc = post.toc.filter((item) => item.depth === 2);
  const showToc = toc.length >= 3;

  return (
    <main className="lx-blog__main">
      <JsonLd data={[blogPostingJsonLd(post, author, await post.getText("raw")), breadcrumbJsonLd(crumbs)]} />
      <article className="lx-post">
        <header className="lx-post__head">
          <nav aria-label="Breadcrumb">
            <ol className="lx-crumbs">
              {crumbs.map((crumb, index) =>
                index === crumbs.length - 1 ? (
                  <li key={crumb.href} aria-current="page">
                    {crumb.name}
                  </li>
                ) : (
                  <li key={crumb.href}>
                    <Link href={crumb.href}>{crumb.name}</Link>
                  </li>
                ),
              )}
            </ol>
          </nav>
          <h1 className="lx-serif lx-post__title">{post.title}</h1>
          <p className="lx-post__dek">{post.description}</p>
          <p className="lx-post__meta">
            {post.draft ? <span className="lx-tag">Draft</span> : null}
            <span>{BLOG_CATEGORY_LABELS[post.category]}</span>
            <span>
              By <a href={author.url}>{author.name}</a>
            </span>
            <span>
              Published <time dateTime={post.date}>{formatDay(post.date)}</time>
            </span>
            {post.updated ? (
              <span>
                Updated <time dateTime={post.updated}>{formatDay(post.updated)}</time>
              </span>
            ) : null}
          </p>
        </header>
        <img
          className="lx-post__cover"
          src={post.cover.src}
          alt={post.cover.alt}
          width={1600}
          height={900}
          loading="eager"
          fetchPriority="high"
          decoding="async"
        />
        <div className={showToc ? "lx-post__body has-toc" : "lx-post__body"}>
          <div className="lx-prose">
            <MDX components={blogMdxComponents} />
          </div>
          {showToc ? (
            <aside className="lx-post__rail">
              <TableOfContents items={toc} />
            </aside>
          ) : null}
        </div>
        <PostCta cta={post.cta} />
      </article>
      {related.length > 0 ? (
        <section className="lx-related" aria-labelledby="related-posts">
          <h2 id="related-posts" className="lx-serif">
            More from the blog
          </h2>
          <ul className="lx-blog__grid">
            {related.map((other) => (
              <li key={other.slug}>
                <PostCard post={other} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
