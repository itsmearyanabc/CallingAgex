import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://callingagex.armedias.com';
  const isProduction = process.env.NEXT_PUBLIC_APP_ENV === 'production';
  return {
    // Staging and local builds are never indexed.
    rules: isProduction
      ? {
          userAgent: '*',
          allow: '/',
          disallow: ['/app', '/admin', '/api', '/onboarding', '/invite', '/auth'],
        }
      : { userAgent: '*', disallow: '/' },
    host: siteUrl,
    ...(isProduction ? { sitemap: `${siteUrl}/sitemap.xml` } : {}),
  };
}
