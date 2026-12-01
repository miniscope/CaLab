/**
 * A CSV table reader for the behaviour importers: RFC 4180 quoting (embedded commas, quotes and
 * line breaks), a leading byte-order mark, CRLF or LF line ends, blank lines skipped, and lines
 * starting with `#` taken as comments (the lab's exports put their settings there). Columns are
 * found by exact header name (case-insensitive, outer space trimmed), never by substring.
 */

/** A table: the header row and the data rows, every row as long as the header. */
export interface CsvTable {
  header: string[];
  rows: string[][];
  /** The 1-based line of each data row in the text, for error messages. */
  lines: number[];
}

/** A malformed table, with the line it was found on (0 when it is the table as a whole). */
export class CsvError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(line > 0 ? `line ${line}: ${message}` : message);
    this.name = 'CsvError';
  }
}

/** Splits `text` into records of fields; a record is `{fields, line}` with its first line. */
function records(text: string): { fields: string[]; line: number }[] {
  const out: { fields: string[]; line: number }[] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let start = 1;
  const endField = () => {
    fields.push(field);
    field = '';
    wasQuoted = false;
  };
  const endRecord = () => {
    const keptQuotes = wasQuoted;
    endField();
    const blank = fields.length === 1 && fields[0].trim() === '' && !keptQuotes;
    const comment = !blank && fields[0].trimStart().startsWith('#');
    if (!blank && !comment) out.push({ fields, line: start });
    fields = [];
    start = line + 1;
  };
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
    } else if (ch === '"' && field === '') {
      quoted = true;
      wasQuoted = true;
    } else if (ch === ',') endField();
    else if (ch === '\n') {
      endRecord();
      line++;
      start = line;
    } else if (ch === '\r') {
      if (body[i + 1] === '\n') i++;
      endRecord();
      line++;
      start = line;
    } else field += ch;
  }
  if (quoted) throw new CsvError('a quoted field is never closed', start);
  if (field !== '' || fields.length > 0) {
    line = start;
    endRecord();
  }
  return out;
}

/** Reads `text` as a table with a header row. Throws {@link CsvError} on an empty or ragged table. */
export function parseCsv(text: string): CsvTable {
  const recs = records(text);
  if (recs.length === 0) throw new CsvError('the file has no header row', 0);
  const header = recs[0].fields.map((h) => h.trim());
  const rows: string[][] = [];
  const lines: number[] = [];
  for (const { fields, line } of recs.slice(1)) {
    if (fields.length !== header.length)
      throw new CsvError(`${fields.length} fields, the header has ${header.length}`, line);
    rows.push(fields);
    lines.push(line);
  }
  return { header, rows, lines };
}

/** A header name as compared: lower case, runs of space collapsed. */
export function normalizeHeader(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * The index of the column named `name` (one of `names` when several spellings are accepted), or -1.
 * The match is the whole header, so `x` never finds `max`.
 */
export function columnIndex(header: readonly string[], ...names: string[]): number {
  const want = new Set(names.map(normalizeHeader));
  return header.findIndex((h) => want.has(normalizeHeader(h)));
}

/** The index of a required column; throws {@link CsvError} naming the accepted spellings. */
export function requireColumn(header: readonly string[], ...names: string[]): number {
  const i = columnIndex(header, ...names);
  if (i < 0)
    throw new CsvError(
      `no column ${names.map((n) => `"${n}"`).join(' or ')} (the header is ${header
        .map((h) => `"${h}"`)
        .join(', ')})`,
      0,
    );
  return i;
}

/** A field as a finite number; a blank is `null`; anything else throws {@link CsvError}. */
export function numberField(value: string, column: string, line: number): number | null {
  const v = value.trim();
  if (v === '' || v.toLowerCase() === 'nan') return null;
  const n = Number(v);
  if (!Number.isFinite(n))
    throw new CsvError(`"${value}" in column "${column}" is not a number`, line);
  return n;
}

/** A field as a whole number (a frame number); throws {@link CsvError} otherwise. */
export function integerField(value: string, column: string, line: number): number {
  const n = numberField(value, column, line);
  if (n === null || !Number.isInteger(n))
    throw new CsvError(`"${value}" in column "${column}" is not a whole number`, line);
  return n;
}
