import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

/**
 * Keeps the Supabase session cookie fresh and sends signed-out visitors to the right login page.
 * This is only a convenience gate: every API call is authorized again by the API itself.
 */
/** Our own hosts. Any other host reaching this app is a reseller's custom domain. */
function isPlatformHost(host: string): boolean {
  const name = host.toLowerCase().replace(/:\d+$/, '');
  const site = (() => {
    try {
      return new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '').hostname;
    } catch {
      return '';
    }
  })();
  return (
    name === site ||
    name === 'localhost' ||
    name === '127.0.0.1' ||
    name === 'armedias.com' ||
    name.endsWith('.armedias.com')
  );
}

const MARKETING = [
  '/',
  '/pricing',
  '/features',
  '/use-cases',
  '/blog',
  '/contact',
  '/hi',
  '/legal',
  '/signup',
];
const isMarketing = (path: string) =>
  MARKETING.some((p) => (p === '/' ? path === '/' : path === p || path.startsWith(`${p}/`)));

export async function middleware(request: NextRequest) {
  const { pathname: path } = request.nextUrl;
  // A reseller's custom domain shows only the (branded) app: never our marketing site or admin.
  if (!isPlatformHost(request.headers.get('host') ?? '')) {
    if (path.startsWith('/admin') || path === '/sitemap.xml') {
      return new NextResponse('Not found', { status: 404 });
    }
    if (path === '/robots.txt') {
      return new NextResponse('User-agent: *\nDisallow: /\n', {
        headers: { 'content-type': 'text/plain' },
      });
    }
    if (path === '/docs') {
      const url = request.nextUrl.clone();
      url.pathname = '/partner-docs';
      return NextResponse.rewrite(url);
    }
    if (isMarketing(path)) {
      // Build the target from the visitor's own host (the partner domain).
      const host =
        request.headers.get('x-forwarded-host') ??
        request.headers.get('host') ??
        request.nextUrl.host;
      const proto =
        request.headers.get('x-forwarded-proto') ?? request.nextUrl.protocol.replace(':', '');
      return NextResponse.redirect(new URL('/login', `${proto}://${host}`));
    }
  }

  // Our public pages need no session work.
  if (
    (isMarketing(path) && path !== '/signup') ||
    path === '/docs' ||
    path === '/robots.txt' ||
    path === '/sitemap.xml'
  ) {
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet) => {
          for (const { name, value } of toSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
        },
      },
    },
  );

  // Verifies the JWT locally against the project's public keys (no network round trip).
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);
  const { pathname, search } = request.nextUrl;

  const needsLogin = (pathname.startsWith('/app') || pathname === '/onboarding') && !signedIn;
  const needsAdminLogin =
    pathname.startsWith('/admin') && !pathname.startsWith('/admin/login') && !signedIn;

  if (needsLogin || needsAdminLogin) {
    const url = request.nextUrl.clone();
    url.pathname = needsAdminLogin ? '/admin/login' : '/login';
    url.search = needsAdminLogin ? '' : `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  matcher: [
    '/app/:path*',
    '/admin/:path*',
    '/onboarding',
    '/invite/:path*',
    '/login',
    '/signup',
    // Only for reseller custom domains (cheap host check, no network):
    '/',
    '/pricing',
    '/features',
    '/use-cases/:path*',
    '/blog/:path*',
    '/contact',
    '/hi',
    '/legal/:path*',
    '/docs',
    '/robots.txt',
    '/sitemap.xml',
  ],
};
