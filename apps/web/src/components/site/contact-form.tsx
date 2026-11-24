'use client';

import { useState, type FormEvent } from 'react';
import { Alert, Field, Turnstile, turnstileEnabled } from '@/components/ui';

const COPY = {
  en: {
    name: 'Your name',
    email: 'Work email',
    phone: 'Phone (optional)',
    company: 'Company',
    useCase: 'What do you want to call about?',
    volume: 'Calls per month (approx.)',
    message: 'Anything else? (optional)',
    send: 'Send',
    sending: 'Sending…',
    done: 'Thanks! We will get back to you within one working day.',
    choose: 'Choose…',
    useCases: {
      lead_qualification: 'Qualifying leads',
      reminders: 'Payment / appointment reminders',
      feedback: 'Feedback & surveys',
      support: 'Support follow-ups',
      other: 'Something else',
    },
    volumes: {
      under_1000: 'Under 1,000 minutes',
      '1000_10000': '1,000 – 10,000 minutes',
      '10000_50000': '10,000 – 50,000 minutes',
      over_50000: 'Over 50,000 minutes',
    },
  },
  hi: {
    name: 'आपका नाम',
    email: 'ईमेल',
    phone: 'फ़ोन (वैकल्पिक)',
    company: 'कंपनी',
    useCase: 'आप किस बारे में कॉल करवाना चाहते हैं?',
    volume: 'हर महीने लगभग कितने मिनट?',
    message: 'और कुछ? (वैकल्पिक)',
    send: 'भेजें',
    sending: 'भेजा जा रहा है…',
    done: 'धन्यवाद! हम एक कार्यदिवस के भीतर आपसे संपर्क करेंगे।',
    choose: 'चुनें…',
    useCases: {
      lead_qualification: 'लीड क्वालिफ़िकेशन',
      reminders: 'पेमेंट / अपॉइंटमेंट रिमाइंडर',
      feedback: 'फ़ीडबैक और सर्वे',
      support: 'सपोर्ट फ़ॉलो-अप',
      other: 'कुछ और',
    },
    volumes: {
      under_1000: '1,000 मिनट से कम',
      '1000_10000': '1,000 – 10,000 मिनट',
      '10000_50000': '10,000 – 50,000 मिनट',
      over_50000: '50,000 मिनट से ज़्यादा',
    },
  },
} as const;

export function ContactForm({ language = 'en' }: { language?: 'en' | 'hi' }) {
  const t = COPY[language];
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    company: '',
    use_case: '',
    monthly_minutes: '',
    message: '',
    website: '',
  });
  const [captcha, setCaptcha] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      // Plain fetch: public pages shouldn't load the sign-in library.
      const res = await fetch('/api/internal/public/leads', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          name: form.name,
          email: form.email,
          phone: form.phone || undefined,
          company: form.company || undefined,
          use_case: form.use_case || undefined,
          monthly_minutes: form.monthly_minutes || undefined,
          message: form.message || undefined,
          website: form.website || undefined,
          source_page: window.location.pathname.slice(0, 200),
          language,
          captcha_token: captcha,
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(payload.error?.message ?? 'Something went wrong. Please try again.');
      }
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  if (done) return <Alert kind="success">{t.done}</Alert>;

  return (
    <form className="tile stack" onSubmit={submit}>
      <Field label={t.name}>
        <input
          value={form.name}
          onChange={set('name')}
          required
          minLength={2}
          maxLength={120}
          autoComplete="name"
        />
      </Field>
      <Field label={t.email}>
        <input
          type="email"
          value={form.email}
          onChange={set('email')}
          required
          autoComplete="email"
        />
      </Field>
      <div className="grid-2">
        <Field label={t.phone}>
          <input
            type="tel"
            value={form.phone}
            onChange={set('phone')}
            autoComplete="tel"
            maxLength={20}
          />
        </Field>
        <Field label={t.company}>
          <input
            value={form.company}
            onChange={set('company')}
            autoComplete="organization"
            maxLength={150}
          />
        </Field>
      </div>
      <div className="grid-2">
        <Field label={t.useCase}>
          <select value={form.use_case} onChange={set('use_case')}>
            <option value="">{t.choose}</option>
            {Object.entries(t.useCases).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t.volume}>
          <select value={form.monthly_minutes} onChange={set('monthly_minutes')}>
            <option value="">{t.choose}</option>
            {Object.entries(t.volumes).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label={t.message}>
        <textarea rows={4} value={form.message} onChange={set('message')} maxLength={3000} />
      </Field>
      {/* Honeypot: hidden from people and screen readers. */}
      <div className="hp-field" aria-hidden="true">
        <label>
          Website
          <input tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} />
        </label>
      </div>
      <Turnstile onToken={setCaptcha} />
      <Alert kind="error">{error}</Alert>
      <div className="row">
        <button className="btn" disabled={busy || (turnstileEnabled && !captcha)}>
          {busy ? t.sending : t.send}
        </button>
      </div>
    </form>
  );
}
