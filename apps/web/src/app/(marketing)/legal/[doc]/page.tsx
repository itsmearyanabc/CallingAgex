import { LEGAL_DOCS } from '@agex/shared/legal';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { LEGAL_CONTENT } from '@/lib/legal-content';
import { pageMetadata } from '@/lib/seo';

const BY_SLUG = Object.values(LEGAL_DOCS).map((d) => ({ ...d, slug: d.path.split('/').pop()! }));

export function generateStaticParams() {
  return BY_SLUG.map((d) => ({ doc: d.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ doc: string }>;
}): Promise<Metadata> {
  const { doc } = await params;
  const meta = BY_SLUG.find((d) => d.slug === doc);
  return meta
    ? pageMetadata({
        title: meta.title,
        description: `${meta.title} for Calling Agex (draft for legal review).`,
        path: meta.path,
      })
    : {};
}

export default async function LegalPage({ params }: { params: Promise<{ doc: string }> }) {
  const { doc } = await params;
  const meta = BY_SLUG.find((d) => d.slug === doc);
  const content = LEGAL_CONTENT[doc];
  if (!meta || !content) notFound();
  return (
    <div className="legal">
      <h1>{meta.title}</h1>
      <p className="muted small">Version {meta.version}</p>
      <div className="alert warning" role="status">
        Draft for legal review. Not yet in force.
      </div>
      <p>{content.intro}</p>
      {content.body}
      <hr />
      <nav className="row small" style={{ flexWrap: 'wrap', gap: '1rem' }}>
        {BY_SLUG.map((d) => (
          <Link key={d.slug} href={d.path}>
            {d.title}
          </Link>
        ))}
      </nav>
    </div>
  );
}
