/** The real WASM trace solver and QC monitor, as the fast loop builds them. */
import { FovAccumulator, Preprocessor, QcMonitor, TraceEngine, TraceLibrary } from './cala-wasm.ts';
import type { TraceBackend } from './fast-loop.ts';
import { paramsHandle } from './params-handle.ts';

/** The accumulator of 0 pixels the fused calls take for a batch without FOV images (one per worker). */
let noImages: FovAccumulator | null = null;

/** The fast loop's trace backend, built on the WASM solver and QC monitor. */
export const traceBackend: TraceBackend = {
  libraryFromBytes: (bytes) => TraceLibrary.fromBytes(bytes),
  newEngine: (lib, params) => new TraceEngine(lib as TraceLibrary, paramsHandle(params)),
  newQc: (s) => {
    const qc = new QcMonitor(s.width, s.height, s.fov, s.noise, paramsHandle(s.params));
    return {
      raw: qc,
      processFrames: (engine, frames, count) =>
        qc.processFrames(engine as TraceEngine, frames, count),
      processFramesShifted: (engine, frames, count, dy, dx) =>
        qc.processFramesShifted(engine as TraceEngine, frames, count, dy, dx),
      setNoise: (noise) => qc.setNoise(noise),
      setKeep: (keep) => qc.setKeep(keep),
      cellMetrics: () => qc.cellMetrics(),
      globalMetrics: () => qc.globalMetrics(),
      neighbours: (slot) => qc.neighbours(slot),
      residualMap: () => qc.residualMap(),
      residualMapDims: () => qc.residualMapDims(),
      free: () => qc.free(),
    };
  },
  backAndTrace: (pre, engine, qc, frames, count, dy, dx, refreshQcNoise, fov) => {
    const p = pre as Preprocessor;
    const e = engine as TraceEngine;
    const images = (fov as FovAccumulator | null) ?? (noImages ??= new FovAccumulator(0));
    return qc
      ? p.backTraceQcFramesRegistered(
          e,
          (qc as typeof qc & { raw: QcMonitor }).raw,
          frames,
          count,
          dy,
          dx,
          refreshQcNoise,
          images,
        )
      : p.backTraceFramesRegistered(e, frames, count, dy, dx, images);
  },
  qcFields: () => ({ cell: QcMonitor.cellFields(), global: QcMonitor.globalFields() }),
};
