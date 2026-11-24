import Link from 'next/link';
import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'Features',
  description:
    'AI voice agents, CSV contact import, scheduled campaigns, live progress, call summaries and transcripts, analytics, team roles, do-not-call lists and GST receipts.',
  path: '/features',
});

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: 'AI voice agents',
    items: [
      [
        'Natural conversations',
        'Your agent listens and replies naturally in English, Hindi or Hinglish, with a male or female voice.',
      ],
      [
        'Guided agent builder',
        'Describe the agent’s role, greeting, questions, answers to common questions and how to end the call.',
      ],
      [
        'Set up and tested by us',
        'Our team builds your agent, tests it, and makes it live. Changes go through the same review.',
      ],
      ['Test calls', 'Call your own phone to hear the agent before any customer does.'],
    ],
  },
  {
    title: 'Contacts & campaigns',
    items: [
      [
        'CSV import',
        'Upload up to 50,000 contacts at once. Columns are detected automatically and errors are reported row by row.',
      ],
      ['Lists', 'Organise contacts into lists and call one or more lists per campaign.'],
      [
        'Calling windows',
        'Choose the hours and days to call. The platform never calls outside 09:00–21:00 India time.',
      ],
      [
        'Live progress',
        'See how many people were called, answered and are left, and pause, resume or stop at any time.',
      ],
    ],
  },
  {
    title: 'Results',
    items: [
      [
        'Call history',
        'Every call with outcome, duration and minutes billed. Search, filter and download as CSV.',
      ],
      [
        'Summaries & transcripts',
        'A short summary and the full conversation for each answered call.',
      ],
      [
        'Dashboard & analytics',
        'Calls per day, answer rate, minutes used, and a “best time to call” heatmap.',
      ],
      ['Notifications', 'Get told when a campaign finishes, pauses, or your minutes run low.'],
    ],
  },
  {
    title: 'Safety & control',
    items: [
      ['Do-not-call list', 'Anyone who asks not to be called is skipped in every future campaign.'],
      ['Consent & purpose', 'Every campaign records its purpose and your consent confirmation.'],
      [
        'Frequency limits',
        'The same number is never called too often or by two campaigns at once.',
      ],
      [
        'Data retention',
        'Choose how long transcripts are kept; older ones are deleted automatically.',
      ],
    ],
  },
  {
    title: 'Team & billing',
    items: [
      ['Team roles', 'Owner, admin, manager, member and viewer, each with the right permissions.'],
      ['Two-factor sign-in', 'Protect accounts with an authenticator app.'],
      [
        'Prepaid minutes',
        '₹5 per minute + GST. Minutes never expire and only answered minutes are billed.',
      ],
      ['GST receipts', 'A proper GST receipt with CGST/SGST or IGST for every purchase.'],
    ],
  },
];

export default function FeaturesPage() {
  return (
    <>
      <section className="hero">
        <div className="site-container">
          <p className="eyebrow">Features</p>
          <h1>Everything you need to call at scale, responsibly</h1>
          <p className="lead">
            Calling Agex combines AI voice agents with the campaign, safety and reporting tools a
            business needs.
          </p>
        </div>
      </section>
      {GROUPS.map((g, i) => (
        <section key={g.title} className={`site-section ${i % 2 === 0 ? 'alt' : ''}`}>
          <div className="site-container">
            <h2>{g.title}</h2>
            <div
              className="grid-3"
              style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))' }}
            >
              {g.items.map(([title, text]) => (
                <div key={title} className="tile">
                  <h3>{title}</h3>
                  <p>{text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      ))}
      <section className="site-section">
        <div className="site-container">
          <div className="tile">
            <h3>Coming next</h3>
            <p>
              Online payments and white-label plans for agencies. The{' '}
              <Link href="/docs">developer API and webhooks</Link> are available on request.{' '}
              <Link href="/contact">Tell us what you need</Link>.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
