import Link from 'next/link';
import { USE_CASES } from '@/lib/use-cases';
import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'Use cases',
  description:
    'How businesses use AI voice agents: lead qualification, payment and appointment reminders, feedback surveys and support follow-ups.',
  path: '/use-cases',
});

export default function UseCasesPage() {
  return (
    <>
      <section className="hero">
        <div className="site-container">
          <p className="eyebrow">Use cases</p>
          <h1>Calls your team shouldn’t have to make by hand</h1>
          <p className="lead">
            AI agents handle the frequent, repetitive calls, so your people can focus on
            conversations that need a human.
          </p>
        </div>
      </section>
      <section className="site-section alt">
        <div className="site-container">
          <div
            className="grid-3"
            style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}
          >
            {USE_CASES.map((u) => (
              <Link key={u.slug} href={`/use-cases/${u.slug}`} className="tile">
                <h3>{u.title}</h3>
                <p>{u.short}</p>
                <p style={{ marginTop: '0.75rem', color: 'var(--accent)' }}>Read more →</p>
              </Link>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
