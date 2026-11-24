'use client';

import { formatINR, quote } from '@agex/shared/money';
import { useState } from 'react';

/** Live estimate: contacts × answer rate × minutes per call → minutes and price incl. GST. */
export function PriceCalculator({ ratePaise = 500 }: { ratePaise?: number }) {
  const [contacts, setContacts] = useState(3000);
  const [answerRate, setAnswerRate] = useState(40);
  const [perCall, setPerCall] = useState(2);
  const minutes = Math.max(1, Math.ceil(contacts * (answerRate / 100) * perCall));
  const q = quote(minutes, ratePaise);

  return (
    <div className="calculator tile">
      <div className="stack">
        <label className="field">
          <span>Contacts to call per month: {contacts.toLocaleString('en-IN')}</span>
          <input
            type="range"
            min={100}
            max={50000}
            step={100}
            value={contacts}
            onChange={(e) => setContacts(Number(e.target.value))}
          />
        </label>
        <label className="field">
          <span>Expected answer rate: {answerRate}%</span>
          <input
            type="range"
            min={10}
            max={90}
            step={5}
            value={answerRate}
            onChange={(e) => setAnswerRate(Number(e.target.value))}
          />
        </label>
        <label className="field">
          <span>Billed minutes per answered call: {perCall}</span>
          <input
            type="range"
            min={1}
            max={10}
            step={1}
            value={perCall}
            onChange={(e) => setPerCall(Number(e.target.value))}
          />
        </label>
      </div>
      <dl aria-live="polite">
        <dt>Estimated minutes</dt>
        <dd>{minutes.toLocaleString('en-IN')}</dd>
        <dt>
          {minutes.toLocaleString('en-IN')} × {formatINR(ratePaise)}
        </dt>
        <dd>{formatINR(q.subtotal_paise)}</dd>
        <dt>GST 18%</dt>
        <dd>{formatINR(q.gst_paise)}</dd>
        <dt className="total">Total per month</dt>
        <dd className="total">{formatINR(q.total_paise)}</dd>
      </dl>
    </div>
  );
}
