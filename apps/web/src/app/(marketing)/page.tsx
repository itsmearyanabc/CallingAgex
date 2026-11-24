import Link from 'next/link';
import { USE_CASES } from '@/lib/use-cases';
import { jsonLd, pageMetadata, SITE_URL } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'AI voice calling agents for Indian businesses',
  description:
    'AI voice agents that call your leads and customers in English, Hindi and Hinglish. Qualify leads, send reminders and collect feedback. Prepaid ₹5 per minute + GST; minutes never expire.',
  path: '/',
  languages: { 'en-IN': '/', 'hi-IN': '/hi' },
});

const FEATURES = [
  {
    title: 'Speaks like your customers',
    text: 'English, Hindi or Hinglish, with a natural voice. Customers just talk; no "press 1".',
  },
  {
    title: 'Set up by our team',
    text: 'Describe your agent in a simple form. We build it, test it with you, and make it live.',
  },
  {
    title: 'Campaigns in minutes',
    text: 'Upload a CSV, pick an agent and a calling window, and launch. Watch progress live.',
  },
  {
    title: 'Summaries and transcripts',
    text: 'Every answered call comes with its outcome, a short summary and the full transcript.',
  },
  {
    title: 'Safe by default',
    text: 'Do-not-call lists, consent checks, calling hours (09:00–21:00 IST max) and frequency limits.',
  },
  {
    title: 'Pay only for answered minutes',
    text: '₹5 per minute + GST, prepaid. Unanswered calls are free and minutes never expire.',
  },
];

const FAQ = [
  [
    'Do I need any technical setup?',
    'No. You sign up, describe what your agent should say, and our team sets it up. You only need a list of phone numbers to call.',
  ],
  ['Which languages are supported?', 'English, Hindi and Hinglish (a natural mix of both).'],
  [
    'How am I billed?',
    'Prepaid minutes at ₹5 per minute plus 18% GST. Only answered calls are billed, rounded up to the next minute. Purchased minutes never expire.',
  ],
  [
    'Can I hear the agent before calling customers?',
    'Yes. You can place test calls to your own phone before launching any campaign.',
  ],
  [
    'Is my data safe?',
    'Your data stays isolated to your organization, team members have roles and permissions, and you choose how long call transcripts are kept.',
  ],
] as const;

export default function HomePage() {
  return (
    <>
      <section className="hero">
        <div className="site-container hero-grid">
          <div>
            <p className="eyebrow">AI voice calling · made for India</p>
            <h1>Your AI calling team, ready in days, not months</h1>
            <p className="lead">
              Calling Agex calls your leads and customers in English, Hindi or Hinglish. It
              qualifies enquiries, sends reminders and collects feedback, so your team only talks to
              the people who matter.
            </p>
            <div className="hero-actions">
              <Link href="/signup" className="btn large">
                Create your agent
              </Link>
              <Link href="/contact" className="btn secondary large">
                Talk to sales
              </Link>
            </div>
            <ul className="hero-points">
              <li>₹5/min + GST, prepaid</li>
              <li>Minutes never expire</li>
              <li>Agent setup included</li>
            </ul>
          </div>
          <div className="call-demo" aria-label="Example call transcript">
            <div className="small muted">Example call · lead qualification</div>
            <div className="bubble agent">
              <span className="who">AI agent</span>
              Namaste! Sunrise Homes se bol rahi hoon, aapne kal 2BHK ke baare mein enquiry ki thi.
              Kya abhi do minute baat ho sakti hai?
            </div>
            <div className="bubble person">
              <span className="who">Customer</span>
              Haan, boliye.
            </div>
            <div className="bubble agent">
              <span className="who">AI agent</span>
              Great! Are you planning to move in within the next three months?
            </div>
            <div className="bubble person">
              <span className="who">Customer</span>
              Yes, by February.
            </div>
            <div className="small muted">
              Summary: Interested · timeline February · wants a site visit
            </div>
          </div>
        </div>
      </section>

      <section className="site-section alt">
        <div className="site-container">
          <h2>Everything you need to run calling campaigns</h2>
          <p className="section-intro">
            One place to design your agent, call your lists, and see what every customer said.
          </p>
          <div className="grid-3">
            {FEATURES.map((f) => (
              <div key={f.title} className="tile">
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </div>
            ))}
          </div>
          <p style={{ marginTop: '1.5rem' }}>
            <Link href="/features">See all features →</Link>
          </p>
        </div>
      </section>

      <section className="site-section">
        <div className="site-container">
          <h2>How it works</h2>
          <p className="section-intro">From sign-up to your first campaign in four steps.</p>
          <ol className="steps">
            <li>
              <h3>Describe your agent</h3>
              <p>Who it is, what it says, what to ask. A guided form, no scripts to code.</p>
            </li>
            <li>
              <h3>We set it up</h3>
              <p>Our team builds and tests your agent, then you try it on your own phone.</p>
            </li>
            <li>
              <h3>Buy minutes</h3>
              <p>Prepaid at ₹5 per minute + GST. Minutes never expire.</p>
            </li>
            <li>
              <h3>Launch campaigns</h3>
              <p>Upload contacts, choose a calling window, and watch results come in.</p>
            </li>
          </ol>
        </div>
      </section>

      <section className="site-section alt">
        <div className="site-container">
          <h2>Built for real business calls</h2>
          <p className="section-intro">Popular ways teams use Calling Agex.</p>
          <div
            className="grid-3"
            style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}
          >
            {USE_CASES.map((u) => (
              <Link key={u.slug} href={`/use-cases/${u.slug}`} className="tile">
                <h3>{u.title}</h3>
                <p>{u.short}</p>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="site-section">
        <div className="site-container">
          <h2>Questions</h2>
          <div className="faq" style={{ maxWidth: '48rem' }}>
            {FAQ.map(([q, a]) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="site-section" style={{ paddingTop: 0 }}>
        <div className="site-container">
          <div className="cta-band">
            <div>
              <h2>Get your first AI agent set up</h2>
              <p>Agent setup is included. You pay for the minutes you use.</p>
            </div>
            <Link href="/signup" className="btn large">
              Create your account
            </Link>
          </div>
        </div>
      </section>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLd({
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          name: 'Calling Agex',
          applicationCategory: 'BusinessApplication',
          operatingSystem: 'Web',
          url: SITE_URL,
          offers: {
            '@type': 'Offer',
            price: '5.00',
            priceCurrency: 'INR',
            description: 'Per minute of answered calls, prepaid, plus 18% GST',
          },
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
