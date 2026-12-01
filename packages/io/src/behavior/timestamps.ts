import { CsvError, integerField, numberField, parseCsv, requireColumn } from './csv.ts';
import type { FrameTimes, HeadOrientationTable } from './types.ts';

/**
 * Miniscope DAQ frame times (`timeStamps.csv`): `Frame Number`, `Time Stamp (ms)` and usually
 * `Buffer Index`. Columns are found by name, in any order. Times are converted to seconds and are
 * not shifted: the first frame of a DAQ recording is often a few milliseconds below zero.
 */
export function parseMiniscopeTimestamps(text: string): FrameTimes {
  const t = parseCsv(text);
  const iFrame = requireColumn(t.header, 'Frame Number');
  const iTime = requireColumn(t.header, 'Time Stamp (ms)');
  const frames: number[] = [];
  const t_s: number[] = [];
  t.rows.forEach((row, r) => {
    const line = t.lines[r];
    const ms = numberField(row[iTime], 'Time Stamp (ms)', line);
    if (ms === null) throw new CsvError('the time stamp is blank', line);
    frames.push(integerField(row[iFrame], 'Frame Number', line));
    t_s.push(ms / 1000);
  });
  assertIncreasing(t_s, t.lines, 'time stamps');
  return { frames, t_s };
}

/**
 * The miniscope IMU's head orientation (`headOrientation.csv`): `Time Stamp (ms)` and the unit
 * quaternion `qw`, `qx`, `qy`, `qz`. The times are on the miniscope's clock.
 */
export function parseHeadOrientation(text: string): HeadOrientationTable {
  const t = parseCsv(text);
  const iTime = requireColumn(t.header, 'Time Stamp (ms)');
  const q = ['qw', 'qx', 'qy', 'qz'].map((c) => requireColumn(t.header, c));
  const out: HeadOrientationTable = { t_s: [], qw: [], qx: [], qy: [], qz: [] };
  t.rows.forEach((row, r) => {
    const line = t.lines[r];
    const ms = numberField(row[iTime], 'Time Stamp (ms)', line);
    const vals = q.map((i, k) => numberField(row[i], ['qw', 'qx', 'qy', 'qz'][k], line));
    if (ms === null || vals.some((v) => v === null))
      throw new CsvError('a time stamp or quaternion value is blank', line);
    out.t_s.push(ms / 1000);
    out.qw.push(vals[0] as number);
    out.qx.push(vals[1] as number);
    out.qy.push(vals[2] as number);
    out.qz.push(vals[3] as number);
  });
  assertIncreasing(out.t_s, t.lines, 'time stamps');
  return out;
}

function assertIncreasing(t: number[], lines: number[], what: string): void {
  for (let i = 1; i < t.length; i++)
    if (!(t[i] > t[i - 1])) throw new CsvError(`the ${what} do not increase`, lines[i]);
}
