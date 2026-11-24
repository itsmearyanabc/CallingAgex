import { describe, expect, it } from 'vitest';
import { effectiveWindow, windowState } from './calling';
import { guessColumns, parseCsv, toCsv } from './csv';

describe('parseCsv', () => {
  it('handles quotes, commas, newlines, CRLF and BOM', () => {
    const text =
      '﻿name,phone\r\n"Sharma, Ravi",98765 43210\r\n"He said ""hi""",+919811111111\n"Multi\nline",9822222222\n\n';
    expect(parseCsv(text)).toEqual([
      ['name', 'phone'],
      ['Sharma, Ravi', '98765 43210'],
      ['He said "hi"', '+919811111111'],
      ['Multi\nline', '9822222222'],
    ]);
  });

  it('can stop after a few rows (preview)', () => {
    expect(parseCsv('a\n1\n2\n3\n', 2)).toEqual([['a'], ['1']]);
  });

  it('guesses columns from headers', () => {
    expect(guessColumns(['Customer Name', 'Mobile', 'Email'])).toEqual({
      phone: 1,
      name: 0,
      email: 2,
    });
    expect(guessColumns(['foo', 'bar'])).toEqual({ phone: null, name: null, email: null });
  });
});

describe('calling window (India time)', () => {
  const weekdays = { start: '10:00', end: '19:00', days: [1, 2, 3, 4, 5, 6] };
  // 2026-11-23 is a Monday. 05:30 UTC = 11:00 IST.
  const mon11 = new Date('2026-11-23T05:30:00Z');
  const mon1850 = new Date('2026-11-23T13:20:00Z');
  const mon20 = new Date('2026-11-23T14:30:00Z');
  const sun11 = new Date('2026-11-22T05:30:00Z');

  it('is open during the window on allowed days', () => {
    expect(windowState(weekdays, mon11)).toEqual({ open: true, closingSoon: false });
    expect(windowState(weekdays, mon20).open).toBe(false);
    expect(windowState(weekdays, sun11).open).toBe(false);
  });

  it('warns when the window is about to close', () => {
    expect(windowState(weekdays, mon1850, 15)).toEqual({ open: true, closingSoon: true });
  });

  it('never goes beyond the platform hard window', () => {
    expect(
      effectiveWindow(
        { start: '07:00', end: '22:00', days: [1] },
        { start: '09:00', end: '21:00' },
      ),
    ).toEqual({
      start: '09:00',
      end: '21:00',
      days: [1],
    });
  });
});

describe('toCsv', () => {
  it('quotes, neutralises formulas, keeps raw columns, and round-trips through parseCsv', () => {
    const out = toCsv(
      ['phone', 'summary'],
      [
        ['+919876543210', '=HYPERLINK("x")'],
        ['+919800000000', 'Said "call back", later\nthanks'],
        ['+919811111111', null],
      ],
      [0],
    );
    expect(out.startsWith('﻿')).toBe(true);
    expect(parseCsv(out.slice(1))).toEqual([
      ['phone', 'summary'],
      ['+919876543210', `'=HYPERLINK("x")`],
      ['+919800000000', 'Said "call back", later\nthanks'],
      ['+919811111111', ''],
    ]);
  });
});
