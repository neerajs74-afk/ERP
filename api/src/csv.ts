/** Small RFC 4180 CSV reader: quoted fields, doubled quotes, CRLF or LF, optional BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', i = 0, quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i += 1; continue;
      }
      field += ch; i += 1; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i += 1; continue; }
    if (ch === ',') { row.push(field); field = ''; i += 1; continue; }
    if (ch === '\r') { i += 1; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i += 1; continue; }
    field += ch; i += 1;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** Rows as objects keyed by lower-case header. Returns the header too. */
export function csvObjects(text: string): { header: string[]; rows: Record<string, string>[] } {
  const all = parseCsv(text);
  if (!all.length) return { header: [], rows: [] };
  const header = all[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const rows = all.slice(1).map((r) => Object.fromEntries(header.map((h, k) => [h, (r[k] ?? '').trim()])));
  return { header, rows };
}

/**
 * Amount as an exact 2-decimal string with sign. Accepts Indian or Western
 * grouping (1,00,000.50 / 100,000.50), a leading minus, or (brackets) for negatives.
 * Returns null when the text is not an amount.
 */
export function parseAmount(raw: string): string | null {
  let t = raw.trim();
  if (!t) return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1).trim(); }
  if (t.startsWith('-')) { neg = !neg; t = t.slice(1).trim(); }
  t = t.replace(/,/g, '');
  const m = /^(\d{1,17})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const v = `${BigInt(m[1])}.${(m[2] ?? '').padEnd(2, '0')}`;
  return neg && v !== '0.00' ? `-${v}` : v;
}

export const absAmount = (v: string) => (v.startsWith('-') ? v.slice(1) : v);
export const isNegative = (v: string) => v.startsWith('-');
export const toPaise = (v: string) => BigInt(v.replace('.', ''));
export const fromPaise = (p: bigint) => {
  const neg = p < 0n; const a = (neg ? -p : p).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${a.slice(0, -2)}.${a.slice(-2)}`;
};
