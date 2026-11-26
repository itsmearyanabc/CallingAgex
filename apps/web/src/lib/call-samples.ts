/**
 * Sample calls for the website: what a Calling Agex agent sounds like.
 *
 * Audio lives in /public/samples/<id>/<n>.m4a (one clip per line) and is generated from these
 * lines by `pnpm --filter @agex/web samples` (scripts/make-call-samples.mjs). Edit a line here,
 * then re-run the script. `speak` is what the voice reads when it differs from what is shown
 * (e.g. Hindi written in Devanagari for the voice, shown in Roman script on the page).
 */

export interface SampleLine {
  who: 'agent' | 'customer';
  text: string;
  speak?: string;
}

export interface CallSample {
  id: string;
  title: string;
  industry: string;
  language: 'English' | 'Hindi' | 'Hinglish';
  /** One line on what happens in the call (also read by screen readers). */
  about: string;
  /** What the agent recorded afterwards, shown under the player. */
  result: string;
  voices: { agent: 'female' | 'male'; customer: 'female' | 'male' };
  lines: SampleLine[];
}

export const CALL_SAMPLES: CallSample[] = [
  {
    id: 'lead-qualification',
    title: 'Lead qualification',
    industry: 'Real estate',
    language: 'Hinglish',
    about:
      'The agent calls a home buyer who enquired online, checks budget and timeline, and books a site visit.',
    result: 'Interested · budget ₹80 lakh · moving by February · site visit Saturday 11 am',
    voices: { agent: 'female', customer: 'male' },
    lines: [
      {
        who: 'agent',
        text: 'Namaste Rahul ji! Main Priya, Sunrise Homes se. Main ek AI assistant hoon. Aapne kal 2BHK ke baare mein enquiry ki thi. Kya do minute baat ho sakti hai?',
        speak:
          'नमस्ते राहुल जी! मैं प्रिया, सनराइज़ होम्स से। मैं एक AI असिस्टेंट हूँ। आपने कल टू बी एच के के बारे में इन्क्वायरी की थी। क्या दो मिनट बात हो सकती है?',
      },
      { who: 'customer', text: 'Haan, boliye. I was looking at the Whitefield project.' },
      {
        who: 'agent',
        text: 'Bahut badhiya. Aap roughly kis budget mein dekh rahe hain?',
        speak: 'बहुत बढ़िया। आप रफ़्ली किस बजट में देख रहे हैं?',
      },
      { who: 'customer', text: 'Around eighty lakh. And we want to move in by February.' },
      {
        who: 'agent',
        text: 'Perfect, February tak possession wale units available hain. Kya main is Saturday subah gyarah baje site visit book kar doon?',
        speak:
          'परफ़ेक्ट, फ़रवरी तक पज़ेशन वाले यूनिट्स अवेलेबल हैं। क्या मैं इस सैटरडे सुबह ग्यारह बजे साइट विज़िट बुक कर दूँ?',
      },
      { who: 'customer', text: 'Yes, Saturday eleven works.' },
      {
        who: 'agent',
        text: 'Done! Aapko WhatsApp par location aur details mil jayengi. Dhanyavaad Rahul ji, aapka din shubh ho!',
        speak: 'डन! आपको व्हाट्सऐप पर लोकेशन और डिटेल्स मिल जाएँगी। धन्यवाद राहुल जी, आपका दिन शुभ हो!',
      },
    ],
  },
  {
    id: 'payment-reminder',
    title: 'Payment reminder',
    industry: 'Lending',
    language: 'English',
    about:
      'A friendly EMI reminder: the customer asks for a few extra days and the agent records the promised date.',
    result: 'Promise to pay · 5 December · asked for the payment link by SMS',
    voices: { agent: 'female', customer: 'male' },
    lines: [
      {
        who: 'agent',
        text: 'Hello, am I speaking with Mr. Arjun Mehta? This is Tara, an AI assistant calling from Swift Finance about your EMI.',
      },
      { who: 'customer', text: 'Yes, speaking.' },
      {
        who: 'agent',
        text: 'Thank you. Your EMI of twelve thousand four hundred rupees was due on the first. Would you be able to pay it this week?',
      },
      { who: 'customer', text: 'My salary comes in late this month. Can I pay on the fifth?' },
      {
        who: 'agent',
        text: "Of course. I've noted the fifth of December. Shall I send you the payment link by SMS?",
      },
      { who: 'customer', text: 'Yes please.' },
      {
        who: 'agent',
        text: "Done, you'll get it in a minute. Thank you, Mr. Mehta, and have a good day.",
      },
    ],
  },
  {
    id: 'appointment-reminder',
    title: 'Appointment reminder',
    industry: 'Healthcare',
    language: 'Hindi',
    about:
      'The agent confirms tomorrow’s clinic appointment; the patient asks to move it, and the agent offers a new slot.',
    result: 'Rescheduled · Thursday 5:30 pm · Dr. Sharma',
    voices: { agent: 'female', customer: 'female' },
    lines: [
      {
        who: 'agent',
        text: 'Namaste, main CareWell Clinic ki AI assistant bol rahi hoon. Kal shaam chaar baje Dr. Sharma ke saath aapka appointment hai. Kya aap aa payengi?',
        speak:
          'नमस्ते, मैं केयरवेल क्लिनिक की AI असिस्टेंट बोल रही हूँ। कल शाम चार बजे डॉक्टर शर्मा के साथ आपका अपॉइंटमेंट है। क्या आप आ पाएँगी?',
      },
      {
        who: 'customer',
        text: 'Kal mushkil hai. Kya Thursday ko ho sakta hai?',
        speak: 'कल मुश्किल है। क्या थर्सडे को हो सकता है?',
      },
      {
        who: 'agent',
        text: 'Ji bilkul. Thursday ko shaam saadhe paanch baje ka slot khaali hai. Kya woh theek rahega?',
        speak: 'जी बिल्कुल। थर्सडे को शाम साढ़े पाँच बजे का स्लॉट ख़ाली है। क्या वो ठीक रहेगा?',
      },
      { who: 'customer', text: 'Haan, woh theek hai.', speak: 'हाँ, वो ठीक है।' },
      {
        who: 'agent',
        text: 'Aapka appointment Thursday shaam saadhe paanch baje ho gaya hai. Dhanyavaad!',
        speak: 'आपका अपॉइंटमेंट थर्सडे शाम साढ़े पाँच बजे हो गया है। धन्यवाद!',
      },
    ],
  },
  {
    id: 'feedback-survey',
    title: 'Feedback survey',
    industry: 'Retail',
    language: 'English',
    about:
      'After a delivery, the agent asks two quick questions, records a rating, and passes on a complaint.',
    result: 'Rating 4 of 5 · packaging was damaged · wants a callback from support',
    voices: { agent: 'male', customer: 'female' },
    lines: [
      {
        who: 'agent',
        text: 'Hi, this is Aman, an AI assistant from UrbanKart. You received your order yesterday. Do you have one minute for two quick questions?',
      },
      { who: 'customer', text: 'Sure, go ahead.' },
      { who: 'agent', text: 'On a scale of one to five, how happy are you with the order?' },
      { who: 'customer', text: 'Four. The product is good, but the box was damaged.' },
      {
        who: 'agent',
        text: "Sorry about the box. I've noted it for our team. Would you like someone from support to call you back?",
      },
      { who: 'customer', text: 'Yes, that would be nice.' },
      {
        who: 'agent',
        text: 'Done. Someone will call you within a day. Thanks for your time, and enjoy your purchase!',
      },
    ],
  },
];
