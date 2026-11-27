import type { Metadata } from "next";
import { BLOG_DESCRIPTION, BLOG_TITLE } from "@/lib/blog/rss";
import { publishedPosts } from "@/lib/blog/source";
import { PostCard } from "./_components/post-card";

export const metadata: Metadata = {
  title: "Blog",
  description: BLOG_DESCRIPTION,
  alternates: {
    canonical: "/blog",
    types: { "application/rss+xml": [{ url: "/blog/rss.xml", title: BLOG_TITLE }] },
  },
  openGraph: { type: "website", siteName: "Narriflow", title: BLOG_TITLE, description: BLOG_DESCRIPTION, url: "/blog", images: [{ url: "/opengraph-image" }] },
};

export default function BlogIndexPage() {
  const [featured, ...rest] = publishedPosts();
  return (
    <main className="lx-blog__main">
      <div className="lx-container lx-blog__index">
        <header className="lx-blog__head">
          <h1 className="lx-serif">Blog</h1>
          <a className="lx-blog__rss" href="/blog/rss.xml">
            RSS
          </a>
        </header>
        {featured ? (
          <>
            <PostCard post={featured} featured />
            {rest.length > 0 ? (
              <ul className="lx-blog__grid">
                {rest.map((post) => (
                  <li key={post.slug}>
                    <PostCard post={post} />
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <p className="lx-blog__empty">Nothing published yet.</p>
        )}
      </div>
    </main>
  );
}
