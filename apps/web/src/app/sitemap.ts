import { LEGAL_DOCS } from '@agex/shared/legal';
import type { MetadataRoute } from 'next';
import { POSTS } from '@/lib/blog';
import { SITE_URL } from '@/lib/seo';
import { USE_CASES } from '@/lib/use-cases';

export default function sitemap(): MetadataRoute.Sitemap {
  const page = (
    path: string,
    priority: number,
    changeFrequency: 'weekly' | 'monthly' | 'yearly' = 'monthly',
    lastModified?: string,
  ) => ({
    url: `${SITE_URL}${path}`,
    priority,
    changeFrequency,
    ...(lastModified ? { lastModified: new Date(lastModified) } : {}),
  });
  return [
    page('/', 1, 'weekly'),
    page('/pricing', 0.9, 'weekly'),
    page('/features', 0.8),
    page('/use-cases', 0.8),
    ...USE_CASES.map((u) => page(`/use-cases/${u.slug}`, 0.7)),
    page('/hi', 0.7),
    page('/contact', 0.6),
    page('/docs', 0.6),
    page('/blog', 0.6, 'weekly'),
    ...POSTS.map((p) => page(`/blog/${p.slug}`, 0.6, 'monthly', p.date)),
    ...Object.values(LEGAL_DOCS).map((d) => page(d.path, 0.2, 'yearly', d.version)),
    page('/signup', 0.5),
  ];
}
