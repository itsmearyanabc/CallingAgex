import type { ReactNode } from 'react';

/**
 * DRAFT legal texts. They must be reviewed and completed by a lawyer before launch
 * (design §7.10-F). Items in [square brackets] are details ARMEDIAS must fill in.
 * Keep the version in @agex/shared/legal in step: bump it when a text changes materially.
 */

const Placeholder = ({ children }: { children: ReactNode }) => (
  <mark style={{ background: 'var(--warning-soft)', color: 'inherit' }}>[{children}]</mark>
);

export const LEGAL_CONTENT: Record<string, { intro: string; body: ReactNode }> = {
  terms: {
    intro:
      'These terms govern your use of Calling Agex, an AI voice-calling service operated by ARMEDIAS.',
    body: (
      <>
        <h2>1. Who we are</h2>
        <p>
          Calling Agex is provided by <Placeholder>ARMEDIAS legal entity name</Placeholder>,{' '}
          <Placeholder>registered address</Placeholder>, GSTIN <Placeholder>GSTIN</Placeholder>{' '}
          (&quot;we&quot;, &quot;us&quot;). By creating an account you agree to these terms on
          behalf of yourself and the organization you register.
        </p>
        <h2>2. The service</h2>
        <p>
          We let you design AI voice agents, which our team configures and makes live, and run
          outbound calling campaigns to contacts you provide. Call outcomes, summaries and
          transcripts are shown in your dashboard. We may use third-party infrastructure partners to
          deliver the service.
        </p>
        <h2>3. Prepaid minutes</h2>
        <ul>
          <li>The service is prepaid only. You buy minutes before calling; there is no credit.</li>
          <li>
            Prices are shown before purchase, e.g. 1,000 minutes × ₹5 = ₹5,000 + 18% GST (₹900) =
            ₹5,900.
          </li>
          <li>Purchased minutes do not expire. They are used until they run out.</li>
          <li>
            Answered calls are billed per started minute. Unanswered, busy and failed calls are not
            billed.
          </li>
          <li>
            Minutes are reserved before each batch of calls. If a call runs longer than reserved,
            the difference is deducted from your next purchase.
          </li>
          <li>Refunds follow our Refund &amp; Cancellation Policy.</li>
        </ul>
        <h2>4. Your responsibilities</h2>
        <ul>
          <li>
            You are responsible for having a lawful basis and, where required, the consent of every
            person you call, and for honouring opt-outs and do-not-call requests.
          </li>
          <li>
            You choose the purpose of each campaign accurately (service, transactional or
            promotional). Promotional calling requires the registrations required by law (e.g.
            TRAI/DLT) and our approval.
          </li>
          <li>You follow our Acceptable Use Policy and keep your account credentials secure.</li>
        </ul>
        <h2>5. Suspension</h2>
        <p>
          We may pause campaigns or suspend an account, with notice where practical, if we receive
          complaints, see unlawful or abusive use, or to protect the service. Unused minutes on a
          suspended account are handled under the Refund Policy.
        </p>
        <h2>6. Data</h2>
        <p>
          For contact data you upload, you are the data fiduciary and we act on your instructions as
          processor. Our Privacy Policy explains how we handle data about you as a user.
        </p>
        <h2>7. Liability</h2>
        <p>
          <Placeholder>
            Limitation of liability, warranties and indemnity: counsel to draft
          </Placeholder>
        </p>
        <h2>8. Law and disputes</h2>
        <p>
          These terms are governed by the laws of India. Courts at <Placeholder>city</Placeholder>{' '}
          have exclusive jurisdiction.
        </p>
      </>
    ),
  },
  privacy: {
    intro:
      'How Calling Agex collects and uses personal data about the people who use our service, under the Digital Personal Data Protection Act, 2023.',
    body: (
      <>
        <h2>What we collect</h2>
        <ul>
          <li>
            Account data: name, email, phone (optional), organization and billing details, GSTIN.
          </li>
          <li>Security data: sign-in events, IP address and browser, two-factor settings.</li>
          <li>Usage data: actions in the dashboard (kept in an audit log), support messages.</li>
          <li>Payment records: amounts, references and receipts (we do not store card details).</li>
        </ul>
        <h2>Why we use it</h2>
        <p>
          To provide and secure the service, bill you and issue GST receipts, support you, meet
          legal obligations, and improve the product. We do not sell personal data.
        </p>
        <h2>Contacts you upload</h2>
        <p>
          Phone numbers, names and call recordings/transcripts of people you call are processed on
          your behalf. You decide how long transcripts are kept (30 days to 3 years); we delete them
          after that period.
        </p>
        <h2>Sharing</h2>
        <p>
          With infrastructure partners that host our database and deliver calls, under contracts
          that protect the data, and with authorities where the law requires it.
        </p>
        <h2>Your rights</h2>
        <p>
          You may ask to access, correct or erase your personal data, withdraw consent, and nominate
          a person to exercise your rights. Contact our Grievance Officer:{' '}
          <Placeholder>name, email, address</Placeholder>. We respond within{' '}
          <Placeholder>timeline</Placeholder>.
        </p>
        <h2>Security and retention</h2>
        <p>
          Data is encrypted in transit, access is limited by role and protected by two-factor
          authentication for staff. We keep account and billing records as long as the law requires
          (e.g. tax records) and delete other data when no longer needed.
        </p>
      </>
    ),
  },
  'acceptable-use': {
    intro: 'What you may not use Calling Agex for. Breaking these rules can lead to suspension.',
    body: (
      <>
        <ul>
          <li>Calling people without a lawful basis or consent, or after they opted out.</li>
          <li>Calling numbers on the national do-not-disturb registry for promotional purposes.</li>
          <li>
            Impersonating a person, company or government body, or hiding who is calling and why.
          </li>
          <li>
            Harassment, threats, abusive debt collection, or calls meant to frighten or deceive.
          </li>
          <li>Fraud, phishing, collecting passwords, OTPs or payment details by voice.</li>
          <li>Political campaigning, gambling, adult content, or anything illegal in India.</li>
          <li>Calling outside the permitted hours (our platform allows 09:00–21:00 IST).</li>
          <li>Attempting to bypass limits, reverse-engineer the service, or overload it.</li>
        </ul>
        <p>
          We may review agent scripts and campaigns, pause them, add numbers to a platform-wide
          do-not-call list, and keep records of complaints.
        </p>
      </>
    ),
  },
  refunds: {
    intro: 'Calling Agex is prepaid. This policy explains when money is refunded.',
    body: (
      <>
        <ul>
          <li>
            Purchased minutes never expire, so there is no loss if you stop calling for a while.
          </li>
          <li>
            Unused minutes may be refunded on request within{' '}
            <Placeholder>number of days</Placeholder> of purchase, at the price paid, minus{' '}
            <Placeholder>any fee</Placeholder>. Minutes already used are not refundable.
          </li>
          <li>Free or promotional minutes have no cash value and are not refundable.</li>
          <li>
            If we suspend your account for breaking our terms, unused minutes are{' '}
            <Placeholder>counsel to decide</Placeholder>.
          </li>
          <li>
            Calls billed in error (for example, a call that was not answered) are credited back as
            minutes after review.
          </li>
          <li>
            Refunds are paid to the original payment method within{' '}
            <Placeholder>working days</Placeholder>; a GST credit note is issued.
          </li>
        </ul>
        <p>
          To request a refund, use the Help button in your dashboard or write to{' '}
          <Placeholder>support email</Placeholder>.
        </p>
      </>
    ),
  },
};
