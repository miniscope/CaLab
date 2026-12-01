/**
 * The CaBaNA WASM calls as plain functions of typed arrays, run in whichever thread loaded the
 * module (the worker; tests call them directly). The logic is in `crates/cabana`; nothing is
 * computed here.
 */
import {
  cabanaVersion,
  cameraToNeural,
  initCabanaWasm,
  positionQc,
  preprocessBehavior,
} from './cabana-wasm.ts';
import type {
  CabanaMessage,
  CabanaReplies,
  PositionQcResult,
  PositionSeries,
  PreprocessInfo,
  PreprocessedArrays,
} from '../workers/cabana-types.ts';

/** Behaviour onto the neural frames (`preprocessBehavior`). */
export function runPreprocess(
  neuralT: Float64Array,
  s: PositionSeries,
  params: string,
): PreprocessedArrays {
  const r = preprocessBehavior(neuralT, s.cameraT, s.x, s.y, s.units, params);
  try {
    return {
      xCm: Float64Array.from(r.xCm()),
      yCm: Float64Array.from(r.yCm()),
      speedCmS: Float64Array.from(r.speedCmS()),
      bin: Int32Array.from(r.bin()),
      tracked: Uint8Array.from(r.tracked()),
      moving: Uint8Array.from(r.moving()),
      info: JSON.parse(r.infoJson()) as PreprocessInfo,
    };
  } finally {
    r.free();
  }
}

/** The position checks of one series (`positionQc`). */
export function runQc(s: PositionSeries, params: string): PositionQcResult {
  const r = positionQc(s.cameraT, s.x, s.y, s.units, params);
  try {
    const parsed = JSON.parse(r.reportJson()) as Pick<PositionQcResult, 'report' | 'events'>;
    return { ...parsed, flags: Uint8Array.from(r.flags()) };
  } finally {
    r.free();
  }
}

/** Answer one request (the WASM module must be initialised). */
export function handle<T extends CabanaMessage['type']>(
  m: Extract<CabanaMessage, { type: T }>,
): CabanaReplies[T];
export function handle(m: CabanaMessage): CabanaReplies[CabanaMessage['type']] {
  switch (m.type) {
    case 'preprocess':
      return runPreprocess(m.neuralT, m.series, m.params);
    case 'qc':
      return runQc(m.series, m.params);
    case 'toNeural':
      return Float64Array.from(cameraToNeural(m.cameraT, m.params));
    case 'version':
      return cabanaVersion();
  }
}

export { initCabanaWasm };
