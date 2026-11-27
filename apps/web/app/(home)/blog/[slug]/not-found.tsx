import Link from "next/link";

export default function BlogPostNotFound() {
  return (
    <main className="lx-blog__main">
      <div className="lx-container lx-blog__missing">
        <h1 className="lx-serif">Post not found</h1>
        <p>It may have moved, or it was never published.</p>
        <Link href="/blog" className="lx-btn lx-btn--blue">
          All posts
        </Link>
      </div>
    </main>
  );
}
