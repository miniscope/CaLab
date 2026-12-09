import {
  CsvError,
  columnIndex,
  integerField,
  normalizeHeader,
  numberField,
  parseCsv,
  requireColumn,
} from './csv.ts';
import type {
  Epoch,
  FrameLabelColumn,
  FrameLabelKind,
  FrameLabelsTable,
  Marker,
  PositionTable,
} from './types.ts';

/** The lab's marker for a frame the tracker lost: both coordinates equal to this. */
export const LOST_POSITION = -1;

/**
 * Tracked position: `x` and `y`, and either `frame` (a camera frame number) or `time_s` (seconds)
 * per row; any other column is ignored (a frame-labels file also serves as a position file). A row
 * is lost when both coordinates equal `lostValue` ({@link LOST_POSITION} unless given; `null`
 * marks none) or either is blank.
 */
export function parsePositionCsv(
  text: string,
  lostValue: number | null = LOST_POSITION,
): PositionTable {
  const t = parseCsv(text);
  const iX = requireColumn(t.header, 'x');
  const iY = requireColumn(t.header, 'y');
  const iFrame = columnIndex(t.header, 'frame');
  const iTime = columnIndex(t.header, 'time_s', 't_s');
  if (iFrame < 0 && iTime < 0)
    throw new CsvError('no column "frame" or "time_s": rows cannot be placed in time', 0);
  const out: PositionTable = {
    frames: iFrame >= 0 ? [] : null,
    t_s: iTime >= 0 ? [] : null,
    x: [],
    y: [],
    n_lost: 0,
  };
  t.rows.forEach((row, r) => {
    const line = t.lines[r];
    if (iFrame >= 0) out.frames?.push(integerField(row[iFrame], 'frame', line));
    if (iTime >= 0) {
      const time = numberField(row[iTime], 'time_s', line);
      if (time === null) throw new CsvError('the time is blank', line);
      out.t_s?.push(time);
    }
    const x = numberField(row[iX], 'x', line);
    const y = numberField(row[iY], 'y', line);
    const lost =
      x === null || y === null || (lostValue !== null && x === lostValue && y === lostValue);
    if (lost) out.n_lost++;
    out.x.push(lost ? null : x);
    out.y.push(lost ? null : y);
  });
  const key = out.frames ?? out.t_s;
  for (let i = 1; key && i < key.length; i++)
    if (!(key[i] > key[i - 1])) throw new CsvError('rows are not in increasing order', t.lines[i]);
  return out;
}

/**
 * Labelled epochs: `label`, `start_s`, `stop_s` (seconds), in any row order. An epoch that stops
 * before it starts is an error; overlapping, very short and out-of-session epochs are kept as
 * they are: judging them needs the session.
 */
export function parseEpochsCsv(text: string): Epoch[] {
  const t = parseCsv(text);
  const iLabel = requireColumn(t.header, 'label');
  const iStart = requireColumn(t.header, 'start_s');
  const iStop = requireColumn(t.header, 'stop_s');
  return t.rows.map((row, r) => {
    const line = t.lines[r];
    const start_s = numberField(row[iStart], 'start_s', line);
    const stop_s = numberField(row[iStop], 'stop_s', line);
    const label = row[iLabel].trim();
    if (start_s === null || stop_s === null)
      throw new CsvError('a start or stop time is blank', line);
    if (label === '') throw new CsvError('the label is blank', line);
    if (stop_s < start_s) throw new CsvError(`the epoch "${label}" stops before it starts`, line);
    return { label, start_s, stop_s };
  });
}

/** Labelled instants: `label`, `time_s` (seconds), in any row order. */
export function parseMarkersCsv(text: string): Marker[] {
  const t = parseCsv(text);
  const iLabel = requireColumn(t.header, 'label');
  const iTime = requireColumn(t.header, 'time_s');
  return t.rows.map((row, r) => {
    const line = t.lines[r];
    const time_s = numberField(row[iTime], 'time_s', line);
    const label = row[iLabel].trim();
    if (time_s === null) throw new CsvError('the time is blank', line);
    if (label === '') throw new CsvError('the label is blank', line);
    return { label, time_s };
  });
}

/** Columns that carry position, not a label. */
const POSITION_COLUMNS = new Set(['x', 'y']);

/** How a column of a frame-labels file is read, from its non-blank values. */
function columnKind(values: (string | null)[]): FrameLabelKind {
  const present = values.filter((v): v is string => v !== null);
  if (present.length > 0 && present.every((v) => v === '0' || v === '1')) return 'binary';
  if (present.length > 0 && present.every((v) => Number.isFinite(Number(v)))) return 'signal';
  return 'categorical';
}

/**
 * Labels per camera frame: a `frame` column and one column per label. A binary column holds 0 and 1,
 * a categorical one text, a signal one numbers; blank is missing, never 0 or "". The `x` and `y`
 * columns are position, not labels, and are skipped. Frames absent from the file stay unscored.
 */
export function parseFrameLabels(text: string): FrameLabelsTable {
  const t = parseCsv(text);
  const iFrame = requireColumn(t.header, 'frame');
  const frames = t.rows.map((row, r) => integerField(row[iFrame], 'frame', t.lines[r]));
  for (let i = 1; i < frames.length; i++)
    if (!(frames[i] > frames[i - 1]))
      throw new CsvError('frames are not in increasing order', t.lines[i]);
  const columns: FrameLabelColumn[] = [];
  t.header.forEach((name, c) => {
    if (c === iFrame || POSITION_COLUMNS.has(normalizeHeader(name))) return;
    const raw = t.rows.map((row) => (row[c].trim() === '' ? null : row[c].trim()));
    const kind = columnKind(raw);
    const values = raw.map((v) => (v === null || kind === 'categorical' ? v : Number(v)));
    columns.push({ name, kind, values });
  });
  if (columns.length === 0) throw new CsvError('the file has no label columns', 0);
  return { frames, columns };
}
