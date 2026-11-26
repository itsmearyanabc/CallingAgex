import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { ApiDocs } from '@/components/api-docs';

// Depends on the visitor's host (a partner's custom domain) or ?p=<partner id>.
export const dynamic = 'force-dynamic';

interface PartnerBrand {
  brand_name: string;
  logo_url: string | null;
  primary_color: string | null;
}

async function partnerBrand(query: string): Promise<PartnerBrand | null> {
  const base = process.env.API_INTERNAL_URL ?? process.env.API_PROXY_URL;
  if (!base) return null;
  try {
    const res = await fetch(`${base}/api/internal/public/branding?${query}`, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(4000),
    });
    return res.ok ? ((await res.json()) as { branding: PartnerBrand | null }).branding : null;
  } catch {
    return null;
  }
}

async function resolve(searchParams: Promise<{ p?: string }>) {
  const host = (await headers()).get('host') ?? '';
  const byHost = await partnerBrand(`host=${encodeURIComponent(host)}`);
  if (byHost) return { brand: byHost, base: `https://${host.replace(/:\d+$/, '')}/api/v1` };
  const { p } = await searchParams;
  if (!p || !/^[0-9a-f-]{36}$/i.test(p)) return null;
  const byId = await partnerBrand(`partner=${p}`);
  const site = process.env.NEXT_PUBLIC_SITE_URL || 'https://callingagex.armedias.com';
  return byId ? { brand: byId, base: `${site}/api/v1` } : null;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ p?: string }>;
}): Promise<Metadata> {
  const r = await resolve(searchParams);
  return {
    title: { absolute: r ? `${r.brand.brand_name} API documentation` : 'API documentation' },
    robots: { index: false, follow: false },
  };
}

export default async function PartnerDocsPage({
  searchParams,
}: {
  searchParams: Promise<{ p?: string }>;
}) {
  const r = await resolve(searchParams);
  if (!r) notFound();
  return (
    <div className="site">
      <header className="site-header">
        <div className="site-container site-header-row">
          <span className="site-logo row" style={{ gap: '0.5rem' }}>
            {r.brand.logo_url ? (
              <img
                src={r.brand.logo_url}
                alt=""
                height={26}
                style={{ maxWidth: 140, objectFit: 'contain' }}
              />
            ) : null}
            {r.brand.brand_name}
          </span>
        </div>
      </header>
      <main>
        <ApiDocs brand={r.brand.brand_name} base={r.base} platform={false} />
      </main>
    </div>
  );
}
