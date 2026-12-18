type Cell = string | number | boolean | null;

export function toCsv(rows: Array<Record<string, Cell>>, opts: { locale: 'en' | 'eu' }): string {
  if (rows.length === 0) return '';
  const sep = opts.locale === 'eu' ? ';' : ',';
  const cell = (v: Cell): string => {
    let s = v === null ? '' : typeof v === 'number' && !Number.isInteger(v) && opts.locale === 'eu' ? String(v).replace('.', ',') : String(v);
    // Spreadsheet formula prefixes in text (not numbers) get a leading quote.
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const keys = Object.keys(rows[0]!);
  return [keys, ...rows.map((r) => keys.map((k) => r[k] ?? null))].map((r) => r.map(cell).join(sep)).join('\n') + '\n';
}
