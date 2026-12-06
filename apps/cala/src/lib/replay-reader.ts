/**
 * The replay-frame worker's core: single frames of a finished run re-read from the recording and
 * preprocessed by look-back's replay path (`LookbackReader.prepare`: recorded flicker and the
 * newest flat field, the session warp and the recorded rigid shift, then the back half), on the
 * run's frame axis. Every frame is a look-back block of its own, started from its session's final
 * back state, so a frame's view depends on the frame only, never on what was read before it.
 * Frames are binned as the run's were (its params' `input.spatial_binning`).
 */
import { LookbackReader, type HistorySource } from './lookback-reader.ts';
import type { ReplayOpen } from '../workers/replay-frame-types.ts';
import { runParams, spatialBinningOf } from './run-params.ts';
import { binnedReader } from './spatial-binning.ts';

export class ReplayReader {
  private readonly reader: LookbackReader;
  private readonly px: number;
  /** Block sequence numbers: one per frame read. */
  private block = 0;

  constructor(recording: HistorySource, open: ReplayOpen) {
    const source = binnedReader(recording, spatialBinningOf(runParams(open.params).params));
    this.px = source.info.width * source.info.height;
    const reader = new LookbackReader(source);
    reader.setParams(open.params);
    // Session warps before the rows, as the live feed sends them.
    open.sessionTransforms.forEach((t, i) => {
      if (t) reader.setSession(i, t);
    });
    const r = open.rows;
    reader.pushRows(0, r.dy, r.dx, r.flags, r.flickerOffset, r.flickerGain);
    if (open.flat) reader.setFlatField(open.flat);
    for (const s of open.states) reader.setBackState(s.state, s.frame);
    this.reader = reader;
  }

  /**
   * Stream frame `frame`, preprocessed (`width * height`, into `out` when given). Reads must not
   * overlap: one at a time.
   */
  async read(frame: number, out = new Float32Array(this.px)): Promise<Float32Array> {
    await this.reader.prepare([{ frame, block: ++this.block }], out);
    return out;
  }

  dispose(): void {
    this.reader.dispose();
  }
}
