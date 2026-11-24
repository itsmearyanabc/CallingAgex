/**
 * Money helpers. All amounts are integer paise (₹1 = 100 paise); never use floats for money.
 * The same GST rounding (half-up) is enforced by the database (callingagex.gst_paise).
 */

export interface Quote {
  minutes: number;
  rate_paise: number;
  gst_rate_bp: number;
  subtotal_paise: number;
  gst_paise: number;
  total_paise: number;
}

export function gstPaise(subtotalPaise: number, gstRateBp: number): number {
  return Math.floor((subtotalPaise * gstRateBp + 5000) / 10000);
}

/** ₹5/min × 1,000 min = ₹5,000 + ₹900 GST (18%) = ₹5,900. */
export function quote(minutes: number, ratePaise: number, gstRateBp = 1800): Quote {
  if (!Number.isInteger(minutes) || minutes <= 0)
    throw new Error('minutes must be a positive integer');
  if (!Number.isInteger(ratePaise) || ratePaise <= 0)
    throw new Error('rate must be a positive integer');
  const subtotal = minutes * ratePaise;
  const gst = gstPaise(subtotal, gstRateBp);
  return {
    minutes,
    rate_paise: ratePaise,
    gst_rate_bp: gstRateBp,
    subtotal_paise: subtotal,
    gst_paise: gst,
    total_paise: subtotal + gst,
  };
}

/** Intra-state supply: CGST + SGST (half each). Inter-state: IGST. */
export function gstSplit(gstPaiseValue: number, sameState: boolean) {
  if (!sameState) return { cgst_paise: 0, sgst_paise: 0, igst_paise: gstPaiseValue };
  const cgst = Math.floor(gstPaiseValue / 2);
  return { cgst_paise: cgst, sgst_paise: gstPaiseValue - cgst, igst_paise: 0 };
}

const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 590000 → "₹5,900.00" (Indian digit grouping). Pass symbol "Rs. " for fonts without ₹. */
export function formatINR(paise: number | string | bigint, symbol = '₹'): string {
  const value = Number(paise);
  const sign = value < 0 ? '-' : '';
  return `${sign}${symbol}${inr.format(Math.abs(value) / 100)}`;
}

export function formatMinutes(minutes: number | string): string {
  return new Intl.NumberFormat('en-IN').format(Number(minutes));
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below100(n: number): string {
  if (n < 20) return ONES[n]!;
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}

function below1000(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  return [hundreds ? `${ONES[hundreds]} Hundred` : '', rest ? below100(rest) : '']
    .filter(Boolean)
    .join(' ');
}

/** Indian numbering: 12,34,56,789 → "Twelve Crore Thirty Four Lakh Fifty Six Thousand ..." */
function wholeInWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${wholeInWords(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (rest) parts.push(below1000(rest));
  return parts.join(' ');
}

/** 590050 → "Rupees Five Thousand Nine Hundred and Fifty Paise Only". */
export function amountInWords(paise: number): string {
  const rupees = Math.floor(paise / 100);
  const p = paise % 100;
  return `Rupees ${wholeInWords(rupees)}${p ? ` and ${below100(p)} Paise` : ''} Only`;
}
