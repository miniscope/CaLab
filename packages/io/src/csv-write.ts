/**
 * CSV text from columns and rows: RFC 4180 quoting, `\n` line ends, and optional `#` note lines
 * before the header (what the values depend on). Readers that skip `#` comments (pandas
 * `comment='#'`, NumPy `genfromtxt`) read the table unchanged; `parseCsv` (`behavior/csv.ts`)
 * reads it back once the note lines are dropped.
 */

/** One cell's value: numbers are written as JavaScript prints them; non-finite numbers and null are empty. */
export type CsvValue = string | number | boolean | null | undefined;

/** A cell as CSV text: quoted when it holds a comma, a quote or a line break. */
export function csvCell(v: CsvValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' && !Number.isFinite(v)) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The CSV text of a table: each note as a `# ` line, the header, then one line per row. */
export function toCsv(
  header: readonly string[],
  rows: readonly (readonly CsvValue[])[],
  notes: readonly string[] = [],
): string {
  const lines = [
    ...notes.map((n) => `# ${n.replace(/[\r\n]+/g, ' ')}`),
    header.map(csvCell).join(','),
    ...rows.map((r) => r.map(csvCell).join(',')),
  ];
  return lines.join('\n') + '\n';
}
