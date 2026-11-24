/**
 * Current versions of the legal documents. Bump a version when its text changes materially:
 * signed-in users are then asked to accept the new version before continuing.
 */
export const LEGAL_DOCS = {
  terms: { title: 'Terms of Service', path: '/legal/terms', version: '2026-11-22' },
  privacy: { title: 'Privacy Policy', path: '/legal/privacy', version: '2026-11-22' },
  acceptable_use: {
    title: 'Acceptable Use Policy',
    path: '/legal/acceptable-use',
    version: '2026-11-22',
  },
  refunds: { title: 'Refund & Cancellation Policy', path: '/legal/refunds', version: '2026-11-22' },
} as const;

export type LegalDoc = keyof typeof LEGAL_DOCS;

/** Documents every user must accept (the DPA is accepted per organization, later). */
export const REQUIRED_LEGAL_DOCS: LegalDoc[] = ['terms', 'privacy', 'acceptable_use', 'refunds'];
