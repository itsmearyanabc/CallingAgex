import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { USE_CASES } from '@/lib/use-cases';
import { pageMetadata } from '@/lib/seo';

export function generateStaticParams() {
  return USE_CASES.map((u) => ({ slug: u.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const u = USE_CASES.find((x) => x.slug === slug);
  return u
    ? pageMetadata({
        title: `${u.title} with AI voice calls`,
        description: u.description,
        path: `/use-cases/${u.slug}`,
      })
    : {};
}

export default async function UseCasePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const u = USE_CASES.find((x) => x.slug === slug);
  if (!u) notFound();
  return (
    <>
      <section className="hero">
        <div className="site-container hero-grid">
          <div>
            <p className="eyebrow">
              <Link href="/use-cases">Use cases</Link> · {u.title}
            </p>
            <h1>{u.title}</h1>
            <p className="lead">{u.description}</p>
            <div className="hero-actions">
              <Link href="/signup" className="btn large">
                Create your agent
              </Link>
              <Link href="/contact" className="btn secondary large">
                Talk to sales
              </Link>
            </div>
          </div>
          <div className="call-demo" aria-label="Example conversation">
            <div className="small muted">Example conversation</div>
            {u.script.map((line, i) => (
              <div key={i} className={`bubble ${line.who}`}>
                <span className="who">{line.who === 'agent' ? 'AI agent' : 'Customer'}</span>
                {line.text}
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="site-section alt">
        <div className="site-container grid-2" style={{ gap: '2rem' }}>
          <div>
            <h2>The problem</h2>
            <p className="muted">{u.problem}</p>
            <h2 style={{ marginTop: '1.5rem' }}>What you get</h2>
            <ul>
              {u.results.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
          <div>
            <h2>How it works</h2>
            <ol>
              {u.how.map((step) => (
                <li key={step} style={{ marginBottom: '0.5rem' }}>
                  {step}
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>
      <section className="site-section">
        <div className="site-container">
          <div className="cta-band">
            <div>
              <h2>Try it with your own list</h2>
              <p>₹5 per minute + GST, prepaid. Only answered minutes are billed.</p>
            </div>
            <Link href="/pricing" className="btn large">
              See pricing
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
