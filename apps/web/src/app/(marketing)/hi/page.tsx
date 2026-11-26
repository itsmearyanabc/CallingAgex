import Link from 'next/link';
import { ContactForm } from '@/components/site/contact-form';
import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'AI कॉलिंग एजेंट — हिंदी, English और Hinglish में',
  description:
    'Calling Agex के AI वॉइस एजेंट आपके लीड्स और ग्राहकों को हिंदी, English या Hinglish में कॉल करते हैं। ₹5 प्रति मिनट + GST, प्रीपेड, मिनट कभी एक्सपायर नहीं होते।',
  path: '/hi',
  languages: { 'en-IN': '/', 'hi-IN': '/hi' },
});

const POINTS: [string, string][] = [
  [
    'आपकी भाषा में बात',
    'एजेंट हिंदी, English या Hinglish में सहज बातचीत करता है। ग्राहक को कोई बटन नहीं दबाना पड़ता।',
  ],
  [
    'एजेंट ख़ुद बनाइए, मिनटों में',
    'आसान फ़ॉर्म में बताइए कि एजेंट क्या बोले, अपने फ़ोन पर टेस्ट कॉल करके सुनिए, और लाइव कीजिए।',
  ],
  ['मिनटों में कैंपेन', 'CSV फ़ाइल अपलोड करें, कॉल का समय चुनें और कैंपेन शुरू करें।'],
  ['हर कॉल का सारांश', 'हर जवाब दी गई कॉल का नतीजा, छोटा सारांश और पूरी बातचीत का टेक्स्ट।'],
  ['सुरक्षित और ज़िम्मेदार', 'Do-not-call सूची, सहमति की पुष्टि, और सुबह 9 से रात 9 बजे तक ही कॉल।'],
  ['सिर्फ़ जवाब दी गई कॉल का पैसा', '₹5 प्रति मिनट + GST। जो कॉल नहीं उठी, उसका कोई चार्ज नहीं।'],
];

export default function HindiLandingPage() {
  return (
    <div lang="hi">
      <section className="hero">
        <div className="site-container">
          <p className="eyebrow">भारत के व्यवसायों के लिए AI कॉलिंग</p>
          <h1>आपकी AI कॉलिंग टीम, कुछ ही दिनों में तैयार</h1>
          <p className="lead">
            Calling Agex आपके लीड्स और ग्राहकों को हिंदी, English या Hinglish में कॉल करता है: लीड क्वालिफ़ाई
            करना, पेमेंट और अपॉइंटमेंट रिमाइंडर, और फ़ीडबैक लेना। आपकी टीम सिर्फ़ ज़रूरी ग्राहकों से बात करती है।
          </p>
          <div className="hero-actions">
            <Link href="/signup" className="btn large">
              अकाउंट बनाएँ
            </Link>
            <a href="#contact" className="btn secondary large">
              हमसे बात करें
            </a>
          </div>
          <ul className="hero-points">
            <li>₹5 प्रति मिनट + GST</li>
            <li>मिनट कभी एक्सपायर नहीं होते</li>
            <li>एजेंट ख़ुद बनाइए और टेस्ट कीजिए</li>
          </ul>
        </div>
      </section>
      <section className="site-section alt">
        <div className="site-container">
          <h2>Calling Agex क्यों?</h2>
          <div className="grid-3">
            {POINTS.map(([title, text]) => (
              <div key={title} className="tile">
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="site-section">
        <div className="site-container">
          <h2>कीमत का उदाहरण</h2>
          <p className="section-intro">
            1,000 मिनट × ₹5 = ₹5,000 + 18% GST (₹900) = <strong>₹5,900</strong>। जितने मिनट इस्तेमाल
            हों, उतने ही कटते हैं, बाकी मिनट आपके खाते में रहते हैं।{' '}
            <Link href="/pricing">पूरी जानकारी (English)</Link>
          </p>
        </div>
      </section>
      <section className="site-section alt" id="contact">
        <div className="site-container contact-grid">
          <div>
            <h2>हमसे संपर्क करें</h2>
            <p className="muted">
              बताइए कि आप किस काम के लिए कॉल करवाना चाहते हैं। हम एक कार्यदिवस के भीतर जवाब देंगे।
            </p>
          </div>
          <ContactForm language="hi" />
        </div>
      </section>
    </div>
  );
}
