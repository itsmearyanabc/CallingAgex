import Link from 'next/link';
import type { ReactNode } from 'react';

export interface Post {
  slug: string;
  title: string;
  description: string;
  date: string; // YYYY-MM-DD
  readMinutes: number;
  body: ReactNode;
}

/** Blog articles. Practical guidance only; anything legal says "check with your adviser". */
export const POSTS: Post[] = [
  {
    slug: 'how-ai-voice-calling-works',
    title: 'How AI voice calling works for Indian businesses',
    description:
      'What an AI voice agent is, what a call sounds like, and where it fits next to your sales and support team.',
    date: '2026-11-22',
    readMinutes: 4,
    body: (
      <>
        <p>
          An AI voice agent is software that makes phone calls and holds a natural conversation: it
          listens, understands what the person says, and replies in a human-sounding voice. Unlike
          an old IVR (&quot;press 1 for sales&quot;), the person simply talks, in English, Hindi or
          a mix of both.
        </p>
        <h2>What happens on a call</h2>
        <ol>
          <li>
            The agent dials the number and introduces your business and the reason for calling.
          </li>
          <li>
            It follows the conversation you designed: questions to ask, answers to common questions,
            and how to end the call politely.
          </li>
          <li>
            After the call you get the outcome (answered, no answer, busy), the duration, a short
            summary and the full transcript.
          </li>
        </ol>
        <h2>Where it works well</h2>
        <p>
          Voice agents shine at calls that are frequent, structured and time-sensitive: qualifying
          new enquiries, reminding people about payments or appointments, collecting feedback, and
          following up after a support visit. See our <Link href="/use-cases">use cases</Link> for
          examples.
        </p>
        <h2>Where people still matter</h2>
        <p>
          Negotiation, sensitive complaints and complex sales still need your team. The best setup
          is a hand-off: the agent makes the first hundred calls, and your people call back the ten
          who are interested.
        </p>
        <h2>Getting started</h2>
        <p>
          With Calling Agex you describe your agent in a simple form (who it is, what it should say,
          what to ask), test it by calling your own phone, and publish it. Then you buy prepaid
          minutes, upload contacts and launch a campaign. <Link href="/pricing">Pricing</Link> is ₹5
          per minute + GST, and minutes never expire.
        </p>
      </>
    ),
  },
  {
    slug: 'outbound-calling-compliance-checklist-india',
    title: 'Consent, DND and calling hours: a practical checklist for outbound calls in India',
    description:
      'A plain-language checklist for running outbound calling campaigns responsibly in India. Not legal advice.',
    date: '2026-11-22',
    readMinutes: 5,
    body: (
      <>
        <p>
          Calling customers is powerful, and it comes with responsibilities. This checklist covers
          the habits we recommend for every campaign. It is <strong>not legal advice</strong>: rules
          change, so confirm your situation with your legal adviser, especially for promotional
          calls.
        </p>
        <h2>1. Know why you are calling</h2>
        <p>
          A call about an existing service or transaction (a delivery, an appointment, a payment
          that is due) is treated differently from a promotional call offering something new. Be
          honest about which one your campaign is. In Calling Agex you choose the purpose for every
          campaign, and promotional calling stays off until it is approved for your account.
        </p>
        <h2>2. Have consent, and keep proof</h2>
        <p>
          Call people who gave you their number for this kind of contact: an enquiry form, a
          purchase, a signed-up service. Record where each list came from. Calling Agex asks you to
          confirm consent when you import contacts, and again when you launch a campaign.
        </p>
        <h2>3. Respect &quot;don&apos;t call me&quot; immediately</h2>
        <p>
          When someone asks not to be called, stop, everywhere. Calling Agex keeps a do-not-call
          list for your organization. Numbers on it are skipped automatically in every future
          campaign, and anyone in your team can add a number straight from the call details.
        </p>
        <h2>4. Call at reasonable hours</h2>
        <p>
          Set a calling window that suits your customers (for example 10:00–19:00) and avoid Sundays
          if they would mind. Calling Agex never calls outside 09:00–21:00 India time, whatever the
          campaign settings say.
        </p>
        <h2>5. Don&apos;t call too often</h2>
        <p>
          Repeated calls annoy people. Calling Agex limits how often the same number can be called
          in 24 hours and never puts one number in two running campaigns at once.
        </p>
        <h2>6. Say who you are</h2>
        <p>
          Your agent should introduce your business and the reason for the call in the first
          sentence. Never pretend to be someone else or ask for OTPs, passwords or card details. Our{' '}
          <Link href="/legal/acceptable-use">Acceptable Use Policy</Link> lists what is not allowed.
        </p>
        <h2>7. Keep data only as long as you need it</h2>
        <p>
          Transcripts are useful, but they are personal data. Choose a retention period in your
          settings; older transcripts are cleared automatically.
        </p>
      </>
    ),
  },
  {
    slug: 'voice-agent-script-tips',
    title: 'Writing a voice agent script people don’t hang up on',
    description:
      'Seven practical tips for the opening line, questions and closing of an AI calling script.',
    date: '2026-11-22',
    readMinutes: 4,
    body: (
      <>
        <p>
          The first five seconds decide whether someone listens or hangs up. These tips come from
          how good human callers work, and they apply just as much to an AI agent.
        </p>
        <h2>1. Lead with who and why</h2>
        <p>
          &quot;Hello, this is Priya from Sunrise Homes, calling about the flat enquiry you made
          yesterday.&quot; Name, business and reason, in one breath.
        </p>
        <h2>2. Ask permission to continue</h2>
        <p>
          &quot;Is this a good time for two minutes?&quot; People who say yes are far more engaged.
          If they say no, offer a callback.
        </p>
        <h2>3. One question at a time</h2>
        <p>
          Short questions with clear answers work best on the phone: &quot;Are you looking to buy
          within three months?&quot; is better than a question with three parts.
        </p>
        <h2>4. Prepare the top five objections</h2>
        <p>
          &quot;Price kitna hai?&quot;, &quot;Send me details on WhatsApp&quot;, &quot;I&apos;m
          busy&quot;, and so on. Write a short, honest answer for each.
        </p>
        <h2>5. Match your customers&apos; language</h2>
        <p>
          If your customers speak Hinglish, a pure-English script sounds cold. See{' '}
          <Link href="/blog/hindi-english-hinglish-voice-agent">
            choosing the agent&apos;s language
          </Link>
          .
        </p>
        <h2>6. Keep it short</h2>
        <p>
          Most good qualification calls take one to three minutes. Shorter calls also cost less,
          since you pay per minute.
        </p>
        <h2>7. End with a clear next step</h2>
        <p>
          &quot;Our advisor will call you this evening&quot; or &quot;You&apos;ll get the brochure
          on this number.&quot; Then thank them and end the call.
        </p>
        <p>
          In Calling Agex, the agent form guides you through each of these parts, and you can test
          the agent on your own phone before any campaign goes out.
        </p>
      </>
    ),
  },
  {
    slug: 'cost-of-ai-calling',
    title: 'How to estimate the cost of AI calling',
    description:
      'A simple way to work out your monthly minutes and spend for an AI calling campaign, with a worked example.',
    date: '2026-11-22',
    readMinutes: 3,
    body: (
      <>
        <p>
          With prepaid per-minute pricing, your cost depends on three numbers: how many people you
          call, how many answer, and how long the answered calls last.
        </p>
        <h2>The formula</h2>
        <p>
          <strong>Minutes ≈ contacts × answer rate × average minutes per answered call</strong>
        </p>
        <p>
          Calling Agex bills answered calls only, rounded up to the next whole minute. Unanswered,
          busy and failed calls cost nothing.
        </p>
        <h2>A worked example</h2>
        <ul>
          <li>3,000 leads a month</li>
          <li>Assume 40% answer (this varies a lot by audience and time of day)</li>
          <li>Assume 2 billed minutes per answered call</li>
        </ul>
        <p>
          3,000 × 0.40 × 2 = <strong>2,400 minutes</strong>. At ₹5 per minute that is ₹12,000, plus
          18% GST (₹2,160): <strong>₹14,160</strong> for the month.
        </p>
        <h2>Make your estimate better</h2>
        <ul>
          <li>Start with a small campaign, then look at your real answer rate in Analytics.</li>
          <li>
            Use the &quot;best time to call&quot; view to call when people pick up, which raises the
            answer rate at no extra cost.
          </li>
          <li>Shorter scripts mean fewer minutes per call.</li>
        </ul>
        <p>
          Minutes you buy never expire, so you can buy for a few months at once. Try the calculator
          on our <Link href="/pricing">pricing page</Link>.
        </p>
      </>
    ),
  },
  {
    slug: 'hindi-english-hinglish-voice-agent',
    title: 'Hindi, English or Hinglish? Choosing your voice agent’s language',
    description:
      'How to choose the language and tone of your AI voice agent for customers across India.',
    date: '2026-11-22',
    readMinutes: 3,
    body: (
      <>
        <p>
          The right language makes a call feel familiar instead of robotic. Here is how to choose.
        </p>
        <h2>Start from how your customers talk to you</h2>
        <p>
          Listen to a few of your team&apos;s real calls. If customers switch between Hindi and
          English mid-sentence, a Hinglish agent will feel natural. If they write to you in formal
          English, keep the agent in English.
        </p>
        <h2>English</h2>
        <p>
          Works well for metro, B2B and professional audiences, and for customers across many states
          who don&apos;t share a regional language.
        </p>
        <h2>Hindi</h2>
        <p>
          Best for Hindi-speaking regions and audiences who are more comfortable in Hindi, for
          example many reminder and feedback calls. Keep sentences simple and avoid heavy
          Sanskritised words.
        </p>
        <h2>Hinglish</h2>
        <p>
          The everyday mix of Hindi and English (&quot;Aapka appointment kal 11 baje hai, will you
          be able to come?&quot;) is often the most natural choice for urban consumer audiences.
        </p>
        <h2>Tips</h2>
        <ul>
          <li>Keep product names and numbers the way customers say them.</li>
          <li>Pick one voice and tone (friendly, formal) and keep it consistent.</li>
          <li>
            Run a small test campaign and read the transcripts. They show where people got confused.
          </li>
        </ul>
        <p>
          You choose the language when you <Link href="/signup">create your agent</Link>, and our
          team helps fine-tune it before it goes live.
        </p>
      </>
    ),
  },
];
