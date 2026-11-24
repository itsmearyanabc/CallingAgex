import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { renderReceipt } from './receipt';

describe('renderReceipt', () => {
  it('produces a one-page A4 PDF for CGST+SGST and IGST receipts', async () => {
    const base = {
      receipt_number: 'AGX/2026-27/00001',
      confirmed_at: '2026-11-22T10:00:00Z',
      minutes: 1000,
      rate_paise: 500,
      subtotal_paise: '500000',
      gst_rate_bp: 1800,
      total_paise: '590000',
      payment_method: 'upi',
      payment_reference: 'UTR123',
      paid_at: '2026-11-21T10:00:00Z',
      plan_snapshot: { name: 'Growth 1,000' },
      buyer_snapshot: {
        name: 'Alpha Motors Pvt Ltd',
        gstin: '27AAPFU0939F1ZV',
        state_code: '27',
        address: { line1: '1 MG Road', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
      },
      seller_snapshot: {
        name: 'ARMEDIAS',
        gstin: null,
        state_code: '27',
        support_email: 'help@x.test',
      },
    };
    for (const variant of [
      { gst_type: 'cgst_sgst' as const, cgst_paise: 45000, sgst_paise: 45000, igst_paise: 0 },
      { gst_type: 'igst' as const, cgst_paise: 0, sgst_paise: 0, igst_paise: 90000 },
    ]) {
      const bytes = await renderReceipt({ ...base, ...variant });
      expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
      expect(doc.getTitle()).toBe('Receipt AGX/2026-27/00001');
    }
  });

  it('survives characters the PDF font cannot draw', async () => {
    const bytes = await renderReceipt({
      receipt_number: 'AGX/2026-27/00002',
      confirmed_at: new Date(),
      minutes: 10,
      rate_paise: 500,
      subtotal_paise: 5000,
      gst_rate_bp: 1800,
      gst_type: 'igst',
      cgst_paise: 0,
      sgst_paise: 0,
      igst_paise: 900,
      total_paise: 5900,
      payment_method: 'bank_transfer',
      payment_reference: null,
      paid_at: null,
      plan_snapshot: null,
      buyer_snapshot: { name: 'राम ट्रेडर्स ₹' },
      seller_snapshot: null,
    });
    expect(bytes.length).toBeGreaterThan(1000);
  });
});
