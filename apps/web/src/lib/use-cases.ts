export interface UseCase {
  slug: string;
  title: string;
  short: string;
  description: string;
  problem: string;
  how: string[];
  script: { who: 'agent' | 'person'; text: string }[];
  results: string[];
}

/** Use cases shown on /use-cases. Keep claims to what the product does today. */
export const USE_CASES: UseCase[] = [
  {
    slug: 'lead-qualification',
    title: 'Lead qualification',
    short: 'Call every new enquiry within minutes and find out who is ready to buy.',
    description:
      'An AI voice agent calls your enquiries from ads, portals and forms, asks your qualifying questions and summarises each call, so your sales team only calls back the warm leads.',
    problem:
      'Leads go cold within hours, and a sales team can only make so many calls a day. Most of those calls end in "not interested" or no answer.',
    how: [
      'Upload your leads as a CSV, or add them one by one.',
      'Your agent introduces your business, asks 3–5 qualifying questions (budget, timeline, location, requirement) and handles common objections.',
      'Every answered call gets a summary and transcript. Filter by outcome and hand the interested ones to your team.',
    ],
    script: [
      {
        who: 'agent',
        text: 'Namaste! I am calling from Sunrise Homes about the 2BHK enquiry you made. Is this a good time?',
      },
      { who: 'person', text: 'Haan, bataiye.' },
      {
        who: 'agent',
        text: 'Great. Are you looking to move in within the next three months, or later?',
      },
    ],
    results: [
      'Call hundreds of leads the same day they arrive',
      'Your team spends its time on interested people only',
      'A summary of what each lead said, ready for follow-up',
    ],
  },
  {
    slug: 'reminders',
    title: 'Payment & appointment reminders',
    short: 'Polite reminder calls for EMIs, renewals, bills and appointments, in Hindi or English.',
    description:
      'Remind customers about due payments, renewals and appointments with a friendly voice call, and capture when they plan to pay or whether they will attend.',
    problem:
      'SMS and WhatsApp reminders are easy to ignore. Manual reminder calls are repetitive and take staff away from customers who need real help.',
    how: [
      'Upload the list of customers to remind and pick a calling window.',
      'The agent reminds them of the due date and asks when they expect to pay or whether they will keep the appointment.',
      'Answers are summarised so your team follows up only where needed.',
    ],
    script: [
      {
        who: 'agent',
        text: 'Hello, this is a reminder from City Clinic about your appointment tomorrow at 11 am. Will you be able to come?',
      },
      { who: 'person', text: 'Mujhe reschedule karna hai.' },
      {
        who: 'agent',
        text: 'No problem. Our front desk will call you to fix a new time. Is this number fine?',
      },
    ],
    results: [
      'Fewer missed payments and no-shows',
      'Respectful, consistent reminders every time',
      'Your staff handle exceptions, not routine calls',
    ],
  },
  {
    slug: 'feedback-surveys',
    title: 'Feedback & surveys',
    short: 'Collect customer feedback by phone, including from people who never fill forms.',
    description:
      'Run short voice surveys after a purchase, delivery or service visit. Hear what customers really think, in their own words, with every answer transcribed.',
    problem:
      'Email and form surveys get tiny response rates, especially from customers who prefer to speak in Hindi or Hinglish.',
    how: [
      'Write 2–4 questions, such as a rating out of 5 and "what could we do better?".',
      'The agent asks them conversationally and lets people answer naturally.',
      'Read summaries and transcripts, and see answer rates by day and hour in Analytics.',
    ],
    script: [
      {
        who: 'agent',
        text: 'Hi, we delivered your order yesterday. On a scale of 1 to 5, how was the delivery?',
      },
      { who: 'person', text: 'Four. The delivery boy was a bit late.' },
      { who: 'agent', text: 'Thank you for telling us. I will share that with the team.' },
    ],
    results: [
      'Feedback from customers who never answer email',
      'Verbatim reasons, not just scores',
      'Spot problems early from call summaries',
    ],
  },
  {
    slug: 'customer-support-follow-up',
    title: 'Support follow-ups',
    short: 'Check that issues were resolved and that customers are happy after a service visit.',
    description:
      'After a complaint is closed or a technician visits, an AI agent calls to confirm the problem is fixed, so unresolved cases come back to your team quickly.',
    problem:
      'Tickets get closed but customers stay unhappy, and you only find out when they churn or post a bad review.',
    how: [
      'Upload the customers whose tickets or visits were completed.',
      'The agent confirms whether the issue is resolved and whether anything else is needed.',
      'Calls where the customer is still unhappy are easy to find from the outcome and summary.',
    ],
    script: [
      {
        who: 'agent',
        text: 'Hello, our technician visited yesterday for your AC service. Is it cooling properly now?',
      },
      { who: 'person', text: 'Nahi, abhi bhi awaaz aa rahi hai.' },
      {
        who: 'agent',
        text: 'Sorry about that. I have noted it and our service team will contact you today.',
      },
    ],
    results: [
      'Catch unresolved issues before they become complaints',
      'Show customers you care, at scale',
      'A record of every follow-up call',
    ],
  },
];
