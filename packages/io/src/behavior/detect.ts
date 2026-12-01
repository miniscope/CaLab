import { CsvError, normalizeHeader, parseCsv } from './csv.ts';
import type { BehaviorFormat } from './types.ts';

/** The first non-comment line of `text`, as header names; throws {@link CsvError} on a broken header. */
function headerOf(text: string): Set<string> {
  // Only the header decides the format: cut the text after the first data line to keep this cheap.
  const end = nthLineEnd(text, 40);
  const t = parseCsv(end < 0 ? text : text.slice(0, end));
  return new Set(t.header.map(normalizeHeader));
}

function nthLineEnd(text: string, n: number): number {
  let at = -1;
  for (let i = 0; i < n; i++) {
    at = text.indexOf('\n', at + 1);
    if (at < 0) return -1;
  }
  return at;
}

/**
 * The reader for a behaviour CSV, decided by its header (never by its file name), or `null` when
 * no reader matches. A file with `frame`, `x`, `y` and any further column is a frame-labels file
 * (it also serves as position); with only those (or `time_s` for `frame`) it is a position file.
 */
export function detectBehaviorFormat(text: string): BehaviorFormat | null {
  let h: Set<string>;
  try {
    h = headerOf(text);
  } catch (e) {
    if (e instanceof CsvError) return null;
    throw e;
  }
  const has = (...names: string[]) => names.every((n) => h.has(n));
  if (has('frame number', 'time stamp (ms)')) return 'miniscope-timestamps';
  if (has('time stamp (ms)', 'qw', 'qx', 'qy', 'qz')) return 'miniscope-head-orientation';
  if (has('label', 'start_s', 'stop_s')) return 'epochs-csv';
  if (has('label', 'time_s')) return 'markers-csv';
  if (has('x', 'y') && (h.has('frame') || h.has('time_s') || h.has('t_s'))) {
    const extra = [...h].filter((n) => !['frame', 'time_s', 't_s', 'x', 'y'].includes(n));
    return extra.length > 0 && h.has('frame') ? 'frame-labels-csv' : 'position-csv';
  }
  if (has('frame') && h.size > 1) return 'frame-labels-csv';
  return null;
}

/** True when the CSV's header has every one of `names` (whole names, case aside); false for a broken header. */
export function hasColumns(text: string, ...names: string[]): boolean {
  try {
    const h = headerOf(text);
    return names.every((n) => h.has(normalizeHeader(n)));
  } catch (e) {
    if (e instanceof CsvError) return false;
    throw e;
  }
}
