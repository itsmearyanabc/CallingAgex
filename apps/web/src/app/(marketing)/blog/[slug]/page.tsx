import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { POSTS } from '@/lib/blog';
import { jsonLd, pageMetadata, SITE_URL } from '@/lib/seo';

export function generateStaticParams() {
  return POSTS.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = POSTS.find((p) => p.slug === slug);
  if (!post) return {};
  const meta = pageMetadata({
    title: post.title,
    description: post.description,
    path: `/blog/${post.slug}`,
  });
  return { ...meta, openGraph: { ...meta.openGraph, type: 'article', publishedTime: post.date } };
}

export default async function BlogPost({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = POSTS.find((p) => p.slug === slug);
  if (!post) notFound();
  const others = POSTS.filter((p) => p.slug !== post.slug).slice(0, 3);
  return (
    <>
      <article className="site-section">
        <div className="site-container">
          <div className="prose" style={{ margin: '0 auto' }}>
            <p className="eyebrow">
              <Link href="/blog">Blog</Link>
            </p>
            <h1 style={{ fontSize: 'clamp(1.8rem, 4vw, 2.6rem)', letterSpacing: '-0.02em' }}>
              {post.title}
            </h1>
            <p className="post-meta">
              {new Date(`${post.date}T00:00:00Z`).toLocaleDateString('en-IN', {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
                timeZone: 'UTC',
              })}{' '}
              · {post.readMinutes} min read
            </p>
            {post.body}
            <div className="cta-band" style={{ marginTop: '2.5rem' }}>
              <div>
                <h2 style={{ fontSize: '1.3rem' }}>Try Calling Agex</h2>
                <p>AI voice agents in English, Hindi and Hinglish. ₹5/min + GST.</p>
              </div>
              <Link href="/signup" className="btn">
                Get started
              </Link>
            </div>
          </div>
        </div>
      </article>
      <section className="site-section alt">
        <div className="site-container">
          <h2>More guides</h2>
          <div className="grid-3">
            {others.map((p) => (
              <Link key={p.slug} href={`/blog/${p.slug}`} className="tile">
                <h3>{p.title}</h3>
                <p>{p.description}</p>
              </Link>
            ))}
          </div>
        </div>
      </section>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLd({
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: post.title,
          description: post.description,
          datePublished: post.date,
          mainEntityOfPage: `${SITE_URL}/blog/${post.slug}`,
          author: { '@type': 'Organization', name: 'Calling Agex' },
          publisher: { '@type': 'Organization', name: 'ARMEDIAS' },
        })}
      />
    </>
  );
}
