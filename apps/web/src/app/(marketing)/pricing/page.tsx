import { formatINR, formatMinutes, quote } from '@agex/shared/money';
import Link from 'next/link';
import { PriceCalculator } from '@/components/site/price-calculator';
import { jsonLd, pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'Pricing: ₹5 per minute, prepaid',
  description:
    'Simple prepaid pricing for AI voice calling: ₹5 per minute + 18% GST. Pay only for answered calls; purchased minutes never expire.',
  path: '/pricing',
});

// Plans change rarely: re-read them from the API at most every 5 minutes.
export const revalidate = 300;

interface Plan {
  id: string;
  name: string;
  description: string | null;
  minutes: number;
  rate_paise: number;
  subtotal_paise: number;
  gst_paise: number;
  total_paise: number;
  badge: string | null;
}

async function loadPlans(): Promise<Plan[]> {
  const base = process.env.API_INTERNAL_URL ?? process.env.API_PROXY_URL;
  if (!base) return [];
  try {
    const res = await fetch(`${base}/api/internal/plans/public`, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    return ((await res.json()) as { plans: Plan[] }).plans;
  } catch {
    return [];
  }
}

/** Shown until plans are created in the admin panel (and if the API can't be reached). */
const EXAMPLES: Plan[] = [1000, 5000, 20000].map((minutes, i) => {
  const q = quote(minutes, 500);
  return {
    id: `example-${minutes}`,
    name: ['Starter', 'Growth', 'Scale'][i]!,
    description: null,
    minutes,
    rate_paise: 500,
    subtotal_paise: q.subtotal_paise,
    gst_paise: q.gst_paise,
    total_paise: q.total_paise,
    badge: i === 1 ? 'Popular' : null,
  };
});

const FAQ = [
  ['Do minutes expire?', 'No. Purchased minutes stay in your account until you use them.'],
  [
    'What counts as a billed minute?',
    'Only answered calls are billed, rounded up to the next whole minute. A 70-second call is 2 minutes. Unanswered, busy and failed calls are free.',
  ],
  [
    'How do I pay?',
    'Choose a pack in your dashboard and pay by bank transfer or UPI. Minutes are added as soon as the payment is confirmed. Online card payments are coming soon.',
  ],
  [
    'Do I get a GST invoice?',
    'Yes. Every purchase gets a GST receipt with your GSTIN, and CGST/SGST or IGST as applicable.',
  ],
  [
    'Is there a setup fee or subscription?',
    'No subscription. Agent setup by our team is included. You only buy minutes.',
  ],
  ['Need a larger volume?', 'Talk to us about custom packs for high monthly volumes.'],
] as const;

export default async function PricingPage() {
  const live = await loadPlans();
  const plans = live.length ? live : EXAMPLES;

  return (
    <>
      <section className="hero" style={{ paddingBottom: '2rem' }}>
        <div className="site-container">
          <p className="eyebrow">Pricing</p>
          <h1>₹5 per minute. Prepaid. Minutes never expire.</h1>
          <p className="lead">
            Pay only for answered calls. No subscription, no setup fee for your agent. Prices below
            show GST so you know the exact amount you pay.
          </p>
        </div>
      </section>

      <section className="site-section" style={{ paddingTop: '1rem' }}>
        <div className="site-container">
          <div className="price-cards">
            {plans.map((p) => (
              <div key={p.id} className={`price-card ${p.badge ? 'featured' : ''}`}>
                {p.badge ? <span className="ribbon">{p.badge}</span> : null}
                <h3 style={{ margin: 0 }}>{p.name}</h3>
                <div className="amount">{formatMinutes(p.minutes)} min</div>
                <div className="muted small">
                  {formatINR(p.rate_paise)} per minute
                  {p.description ? ` · ${p.description}` : ''}
                </div>
                <div className="price-breakdown">
                  <div>
                    {formatINR(p.subtotal_paise)} + {formatINR(p.gst_paise)} GST
                  </div>
                  <div>
                    <strong style={{ color: 'var(--fg)' }}>{formatINR(p.total_paise)}</strong> total
                  </div>
                </div>
                <Link href="/signup" className={`btn ${p.badge ? '' : 'secondary'}`}>
                  Get started
                </Link>
              </div>
            ))}
          </div>
          {live.length === 0 ? (
            <p className="small muted" style={{ marginTop: '0.75rem' }}>
              Example packs. You can buy any number of minutes at ₹5 per minute.
            </p>
          ) : null}
        </div>
      </section>

      <section className="site-section alt">
        <div className="site-container">
          <h2>Estimate your monthly cost</h2>
          <p className="section-intro">
            Move the sliders. Your real answer rate shows up in Analytics after your first campaign.
          </p>
          <PriceCalculator />
        </div>
      </section>

      <section className="site-section">
        <div className="site-container">
          <h2>Pricing questions</h2>
          <div className="faq" style={{ maxWidth: '48rem' }}>
            {FAQ.map(([q, a]) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
          <p style={{ marginTop: '1.5rem' }}>
            <Link href="/contact">Talk to sales about volume pricing →</Link>
          </p>
        </div>
      </section>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLd({
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: 'Calling Agex AI voice calling minutes',
          description: 'Prepaid AI voice calling minutes. Billed on answered calls only.',
          brand: { '@type': 'Brand', name: 'Calling Agex' },
          offers: plans.map((p) => ({
            '@type': 'Offer',
            name: `${p.name} (${p.minutes} minutes)`,
            price: (p.subtotal_paise / 100).toFixed(2),
            priceCurrency: 'INR',
            availability: 'https://schema.org/InStock',
          })),
        })}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLd({
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: FAQ.map(([q, a]) => ({
            '@type': 'Question',
            name: q,
            acceptedAnswer: { '@type': 'Answer', text: a },
          })),
        })}
      />
    </>
  );
}
