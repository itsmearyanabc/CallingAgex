import { describe, expect, it } from 'vitest';
import { amountInWords, formatINR, gstSplit, quote } from './money';

describe('quote', () => {
  it('₹5/min + 18% GST', () => {
    expect(quote(1000, 500)).toEqual({
      minutes: 1000,
      rate_paise: 500,
      gst_rate_bp: 1800,
      subtotal_paise: 500000,
      gst_paise: 90000,
      total_paise: 590000,
    });
    expect(quote(100, 500).total_paise).toBe(59000);
  });

  it('rounds GST half-up in paise for odd rates', () => {
    // 3 × 333 = 999 paise; 18% = 179.82 → 180
    expect(quote(3, 333).gst_paise).toBe(180);
  });

  it('rejects non-integer or zero input', () => {
    expect(() => quote(0, 500)).toThrow();
    expect(() => quote(10, 4.5)).toThrow();
  });
});

describe('gstSplit', () => {
  it('splits CGST/SGST within the same state, IGST otherwise', () => {
    expect(gstSplit(90000, true)).toEqual({ cgst_paise: 45000, sgst_paise: 45000, igst_paise: 0 });
    expect(gstSplit(181, true)).toEqual({ cgst_paise: 90, sgst_paise: 91, igst_paise: 0 });
    expect(gstSplit(90000, false)).toEqual({ cgst_paise: 0, sgst_paise: 0, igst_paise: 90000 });
  });
});

describe('formatting', () => {
  it('uses Indian digit grouping', () => {
    expect(formatINR(590000)).toBe('₹5,900.00');
    expect(formatINR(1234567890)).toBe('₹1,23,45,678.90');
    expect(formatINR(-500, 'Rs. ')).toBe('-Rs. 5.00');
  });

  it('writes amounts in words, Indian style', () => {
    expect(amountInWords(590000)).toBe('Rupees Five Thousand Nine Hundred Only');
    expect(amountInWords(590050)).toBe('Rupees Five Thousand Nine Hundred and Fifty Paise Only');
    expect(amountInWords(123456789)).toBe(
      'Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Eighty Nine Paise Only',
    );
    expect(amountInWords(25_00_00_000_00)).toBe('Rupees Twenty Five Crore Only');
  });
});
