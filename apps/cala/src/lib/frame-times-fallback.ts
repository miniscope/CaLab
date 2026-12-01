/**
 * Sessions whose `timeStamps.csv` has a different number of rows than the videos have frames.
 * The export cannot pair rows with frames there, so its `frame_times_s` come from the frame
 * index and the frame rate (`meta_json.frame_times.source` `rate`) for any run that includes
 * the session. Usually frames were dropped, which shifts every later frame against the rows.
 */

/** One session (or a plain folder) whose export frame times fall back to the rate. */
export interface FrameTimesFallback {
  /** The session's name; null for a plain folder (one recording). */
  session: string | null;
  /** Rows in its `timeStamps.csv`. */
  timestamp_rows: number;
  /** Frames in its videos. */
  frames: number;
  /** What the export's frame times come from instead: frame index ÷ frame rate. */
  times: 'rate';
}

/** The recording facts the fallback is read from (`FrameSourceInfo` satisfies it). */
export interface FrameTimesInfo {
  frameCount: number;
  timestampCount?: number | null;
  sessions?: readonly {
    name: string;
    frameCount: number;
    timestampRows?: number | null;
  }[];
}

/**
 * The sessions of `info` (or the plain folder) with a `timeStamps.csv` whose rows differ from
 * its frames, in session order. Empty when every `timeStamps.csv` matches or a session has none
 * (that session is not a mismatch: it never had times to lose).
 */
export function frameTimesFallbacks(info: FrameTimesInfo | null | undefined): FrameTimesFallback[] {
  if (!info) return [];
  const rows = info.sessions
    ? info.sessions.map((s) => ({
        session: s.name as string | null,
        rows: s.timestampRows ?? null,
        frames: s.frameCount,
      }))
    : [{ session: null, rows: info.timestampCount ?? null, frames: info.frameCount }];
  return rows.flatMap((r) =>
    r.rows !== null && r.rows !== r.frames
      ? [{ session: r.session, timestamp_rows: r.rows, frames: r.frames, times: 'rate' as const }]
      : [],
  );
}

/** One line for a fallback, for the setup page and the run page's warnings. */
export function frameTimesFallbackText(f: FrameTimesFallback): string {
  return `${f.session === null ? '' : `${f.session}: `}timeStamps.csv has ${f.timestamp_rows} rows but the videos have ${f.frames} frames (usually dropped frames), so the export's frame times come from the frame rate instead of the file.`;
}
