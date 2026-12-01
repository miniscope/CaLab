import { describe, expect, it } from 'vitest';
import { frameTimesFallbackText, frameTimesFallbacks } from '../lib/frame-times-fallback.ts';

describe('frameTimesFallbacks', () => {
  it('names a plain folder whose rows differ from its frames', () => {
    const f = frameTimesFallbacks({ frameCount: 100, timestampCount: 97 });
    expect(f).toEqual([{ session: null, timestamp_rows: 97, frames: 100, times: 'rate' }]);
    expect(frameTimesFallbackText(f[0])).toBe(
      "timeStamps.csv has 97 rows but the videos have 100 frames (usually dropped frames), so the export's frame times come from the frame rate instead of the file.",
    );
  });

  it('is empty for matching rows, no timeStamps.csv, or no info', () => {
    expect(frameTimesFallbacks({ frameCount: 100, timestampCount: 100 })).toEqual([]);
    expect(frameTimesFallbacks({ frameCount: 100, timestampCount: null })).toEqual([]);
    expect(frameTimesFallbacks({ frameCount: 100 })).toEqual([]);
    expect(frameTimesFallbacks(null)).toEqual([]);
  });

  it('lists only the mismatched sessions, by name, in order', () => {
    const f = frameTimesFallbacks({
      frameCount: 300,
      sessions: [
        { name: 'a', frameCount: 100, timestampRows: 100 },
        { name: 'b', frameCount: 100, timestampRows: 99 },
        { name: 'c', frameCount: 100, timestampRows: null },
        { name: 'd', frameCount: 100, timestampRows: 120 },
      ],
    });
    expect(f.map((x) => [x.session, x.timestamp_rows, x.frames])).toEqual([
      ['b', 99, 100],
      ['d', 120, 100],
    ]);
    expect(frameTimesFallbackText(f[0]).startsWith('b: timeStamps.csv')).toBe(true);
  });
});
