import Link from 'next/link';
import type { ReactNode } from 'react';
import { CallPlayer, CallSamples } from '@/components/site/call-player';
import { CALL_SAMPLES } from '@/lib/call-samples';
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
    title: 'Build it yourself, in minutes',
    text: 'Describe your agent in a simple form, call your own phone to hear it, and publish it.',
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

const STATS = [
  { label: 'Languages', value: 'EN · HI · Hinglish' },
  { label: 'Price', value: '₹5/min' },
  { label: 'Setup fee', value: '₹0' },
  { label: 'Minutes', value: 'Never expire' },
];

const TICKER = [
  'Lead qualification',
  'Payment reminders',
  'Appointment reminders',
  'Feedback surveys',
  'Order confirmation',
  'Event invites',
  'Renewals',
  'Re-engaging old leads',
];

const PILLARS: { tag: string; title: string; demo: ReactNode; points: string[] }[] = [
  {
    tag: '01 · turn-taking',
    title: 'Customers can interrupt',
    demo: (
      <>
        <div>
          <span className="who">agent ›</span>Our 2BHK units start at sixty-five lakh, and the{' '}
          <span className="cut">clubhouse opens</span>
        </div>
        <div>
          <span className="who caller">caller ›</span>Is there parking?
        </div>
        <div>
          <span className="who">agent ›</span>Yes, every unit comes with one covered parking.
        </div>
      </>
    ),
    points: [
      'Stops talking the moment the customer speaks',
      'Answers the question, then picks up where it left off',
      'Waits patiently, and checks in if the line goes quiet',
    ],
  },
  {
    tag: '02 · language',
    title: 'Speaks the way India talks',
    demo: (
      <>
        <div>
          <span className="who caller">caller ›</span>Haan, but EMI kitna aayega roughly?
        </div>
        <div>
          <span className="who">agent ›</span>Approx ₹48,000 per month, 20 saal ke loan par.
        </div>
      </>
    ),
    points: [
      'English, Hindi and Hinglish in the same call',
      'Natural Indian voices, female or male',
      'Says names, amounts and dates the way people say them',
    ],
  },
  {
    tag: '03 · outcomes',
    title: 'Every call ends with an answer',
    demo: (
      <>
        <div>
          <span className="tag">budget</span> ₹80 lakh <span className="tag">timeline</span>{' '}
          February
        </div>
        <div>
          <span className="tag">result</span> Interested · site visit Saturday 11 am
        </div>
      </>
    ),
    points: [
      'Asks your questions and saves each answer',
      'Marks every call: interested, callback, not interested…',
      'A short written summary and the full transcript',
    ],
  },
  {
    tag: '04 · respect',
    title: '"Don\'t call me" means never again',
    demo: (
      <>
        <div>
          <span className="who caller">caller ›</span>Please don&apos;t call me again.
        </div>
        <div>
          <span className="who">agent ›</span>Of course, I&apos;ve removed your number. Sorry for
          the trouble.
        </div>
        <div>
          <span className="tag">do-not-call</span> added for every future campaign
        </div>
      </>
    ),
    points: [
      'Opt-outs are honoured during the call itself',
      'The agent says it is an AI assistant, up front',
      'Polite goodbyes, never pushy',
    ],
  },
];

const TRUST = [
  {
    tag: 'Calling hours',
    title: 'Only at sensible times',
    text: 'Calls happen only inside your calling window, and never outside 09:00–21:00 India time.',
  },
  {
    tag: 'Do-not-call',
    title: 'Checked on every call',
    text: 'Your do-not-call list and opt-outs are checked again at the moment of dialling.',
  },
  {
    tag: 'Frequency',
    title: 'No call spam',
    text: 'A cap on how often the same number can be called, across all your campaigns.',
  },
  {
    tag: 'Consent',
    title: 'Recorded at launch',
    text: 'Each campaign records who confirmed consent for the list, and when.',
  },
  {
    tag: 'Access',
    title: 'Roles and audit log',
    text: 'Owners, admins, managers and viewers, with a log of every important change.',
  },
  {
    tag: 'Prepaid',
    title: 'No surprise bills',
    text: 'Minutes are reserved before a call starts. When they run out, calling pauses.',
  },
];

const FAQ = [
  [
    'Do I need any technical setup?',
    'No. You sign up, describe what your agent should say, test it on your own phone and publish it. You only need a list of phone numbers to call.',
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
            <h1>
              Your <span className="accent-word">AI calling</span> team,{' '}
              <span className="mark">ready in minutes</span>
            </h1>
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
              <li>Build and test your agent yourself</li>
            </ul>
          </div>
          <CallPlayer sample={CALL_SAMPLES[0]!} compact />
        </div>
        <div className="site-container">
          <div className="stat-strip">
            {STATS.map((st) => (
              <div key={st.label}>
                <div className="label">{st.label}</div>
                <div className="value">{st.value}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <div className="ticker" aria-hidden="true">
        <div className="ticker-track">
          {[...TICKER, ...TICKER].map((t, n) => (
            <span key={n}>{t}</span>
          ))}
        </div>
      </div>

      <section className="site-section" id="listen">
        <div className="site-container">
          <p className="eyebrow">Listen</p>
          <h2>Hear what your customers will hear</h2>
          <p className="section-intro">
            Sample calls for four common jobs. Press play and follow the conversation as it happens,
            then see what the agent recorded at the end.
          </p>
          <CallSamples />
        </div>
      </section>

      <section className="site-section alt">
        <div className="site-container">
          <p className="eyebrow">Why it sounds human</p>
          <h2>Built for real conversations, not robocalls</h2>
          <p className="section-intro">
            Four things that make customers stay on the line, and say what they think.
          </p>
          <div className="pillars">
            {PILLARS.map((pl) => (
              <div key={pl.tag} className="pillar">
                <span className="pillar-tag">{pl.tag}</span>
                <h3>{pl.title}</h3>
                <div className="pillar-demo">{pl.demo}</div>
                <ul>
                  {pl.points.map((pt) => (
                    <li key={pt}>{pt}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="site-section">
        <div className="site-container">
          <p className="eyebrow">Platform</p>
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

      <section className="site-section alt">
        <div className="site-container">
          <p className="eyebrow">Get started</p>
          <h2>How it works</h2>
          <p className="section-intro">From sign-up to your first campaign in four steps.</p>
          <ol className="steps">
            <li>
              <h3>Describe your agent</h3>
              <p>Who it is, what it says, what to ask. A guided form, no scripts to code.</p>
            </li>
            <li>
              <h3>Test it on your phone</h3>
              <p>
                Press “Call me”, talk to your agent and read the conversation live. Then publish.
              </p>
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

      <section className="site-section">
        <div className="site-container">
          <p className="eyebrow">Safe by design</p>
          <h2>Calling rules are built in, not bolted on</h2>
          <p className="section-intro">
            Every call is checked at the moment it is placed, so a campaign can't break the rules
            even when your lists are messy.
          </p>
          <div className="trust-grid">
            {TRUST.map((t) => (
              <div key={t.title} className="tile">
                <div className="mono">{t.tag}</div>
                <h3>{t.title}</h3>
                <p>{t.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="site-section alt">
        <div className="site-container">
          <p className="eyebrow">Use cases</p>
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
          <p className="eyebrow">FAQ</p>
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
              <h2>Build your first AI agent today</h2>
              <p>No setup fees. You pay only for the minutes you use.</p>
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
