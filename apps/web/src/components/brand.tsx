'use client';

import { useEffect, useState } from 'react';
import { Logo } from './logo';

/** A reseller's brand, shown instead of ours to their clients. */
export interface Brand {
  /** The reseller's organization id (used for its branded API docs). */
  partner_id?: string | null;
  name: string;
  logo_url: string | null;
  primary_color: string | null;
  support_email: string | null;
  support_phone: string | null;
  website: string | null;
}

export const PLATFORM_NAME = 'Calling Agex';

/** Logo + name for the sidebar / sign-in cards. */
export function BrandMark({ brand }: { brand: Brand | null | undefined }) {
  if (!brand) return <Logo size={24} />;
  return (
    <span className="row" style={{ gap: '0.5rem' }}>
      {brand.logo_url ? (
        <img
          src={brand.logo_url}
          alt=""
          height={24}
          style={{ maxWidth: 120, objectFit: 'contain' }}
        />
      ) : null}
      <span>{brand.name}</span>
    </span>
  );
}

/** Readable text colour (black or white) on top of a brand colour. */
function textOn(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.4 ? '#0b1020' : '#ffffff';
}

/** Applies a brand's colour and page title while mounted; restores ours afterwards. */
export function useBrandTheme(brand: Brand | null | undefined) {
  useEffect(() => {
    const root = document.documentElement;
    if (!brand) return;
    const previousTitle = document.title;
    document.title = brand.name;
    if (brand.primary_color) {
      root.style.setProperty('--accent', brand.primary_color);
      root.style.setProperty('--accent-fg', textOn(brand.primary_color));
      root.style.setProperty(
        '--accent-soft',
        `color-mix(in srgb, ${brand.primary_color} 14%, transparent)`,
      );
    }
    return () => {
      document.title = previousTitle;
      root.style.removeProperty('--accent');
      root.style.removeProperty('--accent-fg');
      root.style.removeProperty('--accent-soft');
    };
  }, [brand]);
}

/**
 * Branding for the host being visited (a reseller's custom domain), for pages shown before
 * sign-in. `undefined` while loading, `null` on our own domain.
 */
export function useHostBranding(): Brand | null | undefined {
  const [brand, setBrand] = useState<Brand | null | undefined>(undefined);
  useEffect(() => {
    fetch(`/api/internal/public/branding?host=${encodeURIComponent(window.location.host)}`)
      .then((r) => r.json())
      .then((d: { branding: (Omit<Brand, 'name'> & { brand_name: string }) | null }) =>
        setBrand(
          d.branding
            ? {
                name: d.branding.brand_name,
                logo_url: d.branding.logo_url,
                primary_color: d.branding.primary_color,
                support_email: d.branding.support_email,
                support_phone: d.branding.support_phone,
                website: d.branding.website,
              }
            : null,
        ),
      )
      .catch(() => setBrand(null));
  }, []);
  useBrandTheme(brand);
  return brand;
}
