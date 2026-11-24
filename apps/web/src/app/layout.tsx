import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://callingagex.armedias.com';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: 'Calling Agex — AI voice calling for businesses',
    template: '%s · Calling Agex',
  },
  description:
    'AI voice agents that call your leads and customers in English, Hindi and Hinglish. Prepaid, ₹5 per minute + GST.',
  openGraph: {
    type: 'website',
    siteName: 'Calling Agex',
    url: siteUrl,
    locale: 'en_IN',
  },
  twitter: { card: 'summary_large_image' },
  // Search Console / Bing verification codes, set once the site is registered.
  verification: {
    ...(process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION
      ? { google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION }
      : {}),
    ...(process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION
      ? { other: { 'msvalidate.01': process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION } }
      : {}),
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
