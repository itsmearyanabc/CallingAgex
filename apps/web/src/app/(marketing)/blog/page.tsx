import Link from 'next/link';
import { POSTS } from '@/lib/blog';
import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'Blog: AI voice calling guides',
  description:
    'Practical guides on AI voice calling in India: scripts, costs, languages and running campaigns responsibly.',
  path: '/blog',
});

const date = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

export default function BlogIndex() {
  const posts = [...POSTS].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <>
      <section className="hero" style={{ paddingBottom: '2rem' }}>
        <div className="site-container">
          <p className="eyebrow">Blog</p>
          <h1>Guides for better business calls</h1>
        </div>
      </section>
      <section className="site-section" style={{ paddingTop: 0 }}>
        <div
          className="site-container stack"
          style={{ maxWidth: '48rem', marginLeft: 'auto', marginRight: 'auto' }}
        >
          {posts.map((p) => (
            <Link key={p.slug} href={`/blog/${p.slug}`} className="tile">
              <h3>{p.title}</h3>
              <p>{p.description}</p>
              <p className="post-meta" style={{ marginTop: '0.5rem' }}>
                {date(p.date)} · {p.readMinutes} min read
              </p>
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}
