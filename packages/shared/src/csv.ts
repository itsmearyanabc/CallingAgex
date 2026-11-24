/**
 * Small RFC 4180 CSV parser (quotes, escaped quotes, commas/newlines inside quotes, CRLF, BOM).
 * Shared by the browser (column preview) and the worker (import), so both read files identically.
 */
export function parseCsv(text: string, maxRows = Number.POSITIVE_INFINITY): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };

  for (; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      if (rows.length >= maxRows) return rows;
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

/** Guesses which column holds phone numbers / names from header text. */
export function guessColumns(header: string[]): {
  phone: number | null;
  name: number | null;
  email: number | null;
} {
  const find = (re: RegExp) => {
    const index = header.findIndex((h) => re.test(h.trim().toLowerCase()));
    return index >= 0 ? index : null;
  };
  return {
    phone: find(
      /^(phone|mobile|mobile number|phone number|number|contact|contact number|whatsapp|mob|cell)$/,
    ),
    name: find(/^(name|full name|customer name|contact name|first name)$/),
    email: find(/^(email|e-mail|email address)$/),
  };
}

/**
 * Builds a CSV document (RFC 4180 quoting, CRLF, UTF-8 BOM so Excel reads Indian names correctly).
 * Text that a spreadsheet would run as a formula (=, +, -, @ …) is prefixed with ' unless the
 * column is listed in `rawColumns` (e.g. phone numbers we generate ourselves).
 */
const BOM = String.fromCharCode(0xfeff);

export function toCsv(
  header: string[],
  rows: (string | number | null | undefined)[][],
  rawColumns: number[] = [],
): string {
  const cell = (value: string | number | null | undefined, column: number) => {
    if (value == null) return '';
    let s = String(value);
    if (typeof value === 'string' && !rawColumns.includes(column) && /^[=+\-@\t\r]/.test(s))
      s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${BOM}${[header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
