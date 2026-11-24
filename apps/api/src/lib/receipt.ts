import { amountInWords, formatINR, formatMinutes } from '@agex/shared';
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';

/**
 * Payment receipt PDF, generated on demand from the purchase's frozen snapshots (so it never
 * changes after confirmation). ⚖️ Title and fields are designed to become a full GST tax
 * invoice once ARMEDIAS's CA confirms the required format.
 */

interface Party {
  name?: string | null;
  gstin?: string | null;
  state_code?: string | null;
  address?: Record<string, string> | null;
  support_email?: string | null;
}

export interface ReceiptData {
  receipt_number: string;
  confirmed_at: Date | string;
  minutes: number;
  rate_paise: number;
  subtotal_paise: number | string;
  gst_rate_bp: number;
  gst_type: 'cgst_sgst' | 'igst';
  cgst_paise: number | string;
  sgst_paise: number | string;
  igst_paise: number | string;
  total_paise: number | string;
  payment_method: string;
  payment_reference: string | null;
  paid_at: Date | string | null;
  plan_snapshot: { name?: string } | null;
  buyer_snapshot: Party | null;
  seller_snapshot: Party | null;
}

// Standard PDF fonts can't draw "₹", so amounts use "Rs.".
const money = (paise: number | string) => formatINR(Number(paise), 'Rs. ');

function addressLines(address: Record<string, string> | null | undefined): string[] {
  if (!address) return [];
  const { line1, line2, city, state, pincode } = address;
  return [line1, line2, [city, state, pincode].filter(Boolean).join(', ')].filter(
    (line): line is string => Boolean(line && line.trim()),
  );
}

function dateIST(value: Date | string | null): string {
  if (!value) return '-';
  return new Date(value).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

/** pdf-lib's standard fonts only support WinAnsi; replace anything else. */
function safe(text: string | null | undefined): string {
  return (text ?? '').replace(/₹/g, 'Rs.').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

export async function renderReceipt(data: ReceiptData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Receipt ${data.receipt_number}`);
  pdf.setCreator('Calling Agex');
  const page: PDFPage = pdf.addPage([595.28, 841.89]); // A4
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const grey = rgb(0.4, 0.45, 0.5);
  const dark = rgb(0.06, 0.09, 0.16);
  const margin = 50;
  const width = page.getWidth() - margin * 2;
  let y = page.getHeight() - margin;

  const text = (value: string, x: number, size = 10, font: PDFFont = regular, color = dark) =>
    page.drawText(safe(value), { x, y, size, font, color });
  const right = (value: string, xRight: number, size = 10, font: PDFFont = regular) =>
    page.drawText(safe(value), {
      x: xRight - font.widthOfTextAtSize(safe(value), size),
      y,
      size,
      font,
      color: dark,
    });
  const line = (thickness = 0.5) => {
    page.drawLine({
      start: { x: margin, y },
      end: { x: margin + width, y },
      thickness,
      color: rgb(0.85, 0.87, 0.9),
    });
  };

  const seller = data.seller_snapshot ?? {};
  const buyer = data.buyer_snapshot ?? {};

  // Header
  text(seller.name || 'ARMEDIAS', margin, 16, bold);
  right('PAYMENT RECEIPT', margin + width, 14, bold);
  y -= 16;
  for (const l of addressLines(seller.address)) {
    text(l, margin, 9, regular, grey);
    y -= 12;
  }
  if (seller.gstin) {
    text(`GSTIN: ${seller.gstin}`, margin, 9, regular, grey);
    y -= 12;
  }
  y -= 10;
  line(1);
  y -= 22;

  // Receipt meta + buyer
  const metaX = margin + width - 200;
  text('Billed to', margin, 9, bold, grey);
  text('Receipt no.', metaX, 9, bold, grey);
  right(data.receipt_number, margin + width, 10, bold);
  y -= 14;
  text(buyer.name || '-', margin, 11, bold);
  text('Date', metaX, 9, bold, grey);
  right(dateIST(data.confirmed_at), margin + width);
  y -= 14;
  const buyerLines = [
    ...addressLines(buyer.address),
    ...(buyer.gstin ? [`GSTIN: ${buyer.gstin}`] : []),
    ...(buyer.state_code ? [`State code: ${buyer.state_code}`] : []),
  ];
  text('Place of supply', metaX, 9, bold, grey);
  right(buyer.state_code ?? '-', margin + width);
  for (const l of buyerLines) {
    text(l, margin, 9, regular, grey);
    y -= 12;
  }
  y -= 18;

  // Line items
  const cols = { desc: margin, qty: margin + 290, rate: margin + 380, amount: margin + width };
  text('Description', cols.desc, 9, bold, grey);
  right('Minutes', cols.qty + 40, 9, bold);
  right('Rate', cols.rate + 50, 9, bold);
  right('Amount', cols.amount, 9, bold);
  y -= 8;
  line();
  y -= 16;
  text(
    `Calling Agex AI voice calling minutes${data.plan_snapshot?.name ? ` (${data.plan_snapshot.name})` : ''}`,
    cols.desc,
  );
  right(formatMinutes(data.minutes), cols.qty + 40);
  right(money(data.rate_paise), cols.rate + 50);
  right(money(data.subtotal_paise), cols.amount);
  y -= 8;
  line();
  y -= 18;

  // Totals
  const labelX = margin + width - 220;
  const totalRow = (label: string, value: string, strong = false) => {
    text(label, labelX, strong ? 11 : 10, strong ? bold : regular);
    right(value, margin + width, strong ? 11 : 10, strong ? bold : regular);
    y -= strong ? 18 : 15;
  };
  const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;
  totalRow('Taxable value', money(data.subtotal_paise));
  if (data.gst_type === 'igst') {
    totalRow(`IGST @ ${pct(data.gst_rate_bp)}`, money(data.igst_paise));
  } else {
    totalRow(`CGST @ ${pct(data.gst_rate_bp / 2)}`, money(data.cgst_paise));
    totalRow(`SGST @ ${pct(data.gst_rate_bp / 2)}`, money(data.sgst_paise));
  }
  y += 4;
  page.drawLine({
    start: { x: labelX, y: y + 8 },
    end: { x: margin + width, y: y + 8 },
    thickness: 0.5,
    color: rgb(0.85, 0.87, 0.9),
  });
  y -= 6;
  totalRow('Total paid', money(data.total_paise), true);
  y -= 6;
  text(amountInWords(Number(data.total_paise)), margin, 9, regular, grey);
  y -= 30;

  // Payment
  text('Payment', margin, 9, bold, grey);
  y -= 14;
  const method = data.payment_method.replace('_', ' ');
  text(
    `${method.charAt(0).toUpperCase()}${method.slice(1)}${data.payment_reference ? ` - Ref. ${data.payment_reference}` : ''}${data.paid_at ? ` - ${dateIST(data.paid_at)}` : ''}`,
    margin,
  );
  y -= 14;
  text(
    `${formatMinutes(data.minutes)} prepaid minutes credited. Minutes do not expire.`,
    margin,
    9,
    regular,
    grey,
  );

  // Footer
  y = margin + 20;
  line();
  y -= 14;
  text(
    `This is a computer-generated receipt and does not need a signature.${seller.support_email ? ` Questions: ${seller.support_email}` : ''}`,
    margin,
    8,
    regular,
    grey,
  );

  return pdf.save();
}
