import { ContactForm } from '@/components/site/contact-form';
import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'Contact sales',
  description:
    'Talk to the Calling Agex team about AI voice calling for your business, volume pricing and agent setup.',
  path: '/contact',
});

export default function ContactPage() {
  return (
    <section className="hero">
      <div className="site-container contact-grid">
        <div>
          <p className="eyebrow">Contact</p>
          <h1>Talk to us</h1>
          <p className="lead">
            Tell us what you want your AI agent to do. We will reply within one working day with how
            it would work for you and what it would cost.
          </p>
          <ul className="hero-points" style={{ flexDirection: 'column', gap: '0.5rem' }}>
            <li>Help designing your agent and script</li>
            <li>Volume pricing for large monthly usage</li>
            <li>Agencies and resellers welcome</li>
          </ul>
          <p className="small muted" style={{ marginTop: '1.5rem' }}>
            Already a customer? Use the Help button inside your dashboard.
          </p>
        </div>
        <ContactForm />
      </div>
    </section>
  );
}
