import { describe, expect, it } from 'vitest';
import { exportSessionBlock, type SessionRecord } from '../lib/session-export.ts';

const record = (over: Partial<SessionRecord> = {}): SessionRecord => ({
  index: 1,
  name: 'My_V4_Miniscope',
  dir: 'Data/2026_11_10/14_02_33/My_V4_Miniscope',
  resultsPath: '2026_11_10/14_02_33/My_V4_Miniscope',
  startFrame: 100,
  frames: 50,
  fps: 30,
  recordingStartMs: Date.UTC(2026, 10, 10, 14, 2, 33),
  status: 'written',
  ...over,
});

describe('exportSessionBlock', () => {
  it('describes the session', () => {
    expect(exportSessionBlock(record(), 'separate', 3)).toEqual({
      mode: 'separate',
      index: 1,
      count: 3,
      name: 'My_V4_Miniscope',
      path: 'Data/2026_11_10/14_02_33/My_V4_Miniscope',
      start_frame: 100,
      frames: 50,
    });
  });
});
