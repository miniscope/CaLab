/**
 * The CaBaNA WASM calls as plain functions of typed arrays, run in whichever thread loaded the
 * module (the worker; tests call them directly). The logic is in `crates/cabana`; nothing is
 * computed here.
 */
import {
  cabanaVersion,
  cameraToNeural,
  placeAnalysisId,
  initCabanaWasm,
  placeCells,
  positionQc,
  preprocessBehavior,
  rngVersion,
} from './cabana-wasm.ts';
import { parseFields, type PlaceResults } from './place-results.ts';
import type {
  CabanaMessage,
  CabanaReplies,
  PlaceProgress,
  PlaceRequest,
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

/**
 * The place-cell analysis of one session (`placeCells`, keyed with the shared analysis id).
 * `onProgress` is called between batches of shuffles.
 */
export function runPlace(q: PlaceRequest, onProgress?: (p: PlaceProgress) => void): PlaceResults {
  const r = placeCells(
    q.activity,
    q.nCells,
    q.fsHz,
    q.xCm,
    q.yCm,
    q.moving,
    Float64Array.from(q.arena),
    q.params,
    placeAnalysisId(),
    onProgress ? (done: number, total: number) => void onProgress({ done, total }) : undefined,
  );
  try {
    return {
      analysis: placeAnalysisId(),
      coreVersion: cabanaVersion(),
      rngVersion: rngVersion(),
      sigmaCm: r.sigmaCm,
      binCm: r.binCm,
      gridNx: r.gridNx,
      gridNy: r.gridNy,
      minShiftFrames: r.minShiftFrames,
      nShuffles: r.nShuffles,
      planHash: r.planHash.toString(),
      negativeSamplesClipped: r.negativeSamplesClipped,
      cellsNonfinite: r.cellsNonfinite,
      information: Float64Array.from(r.information),
      informationP: Float64Array.from(r.informationP),
      informationPAdj: Float64Array.from(r.informationPAdj),
      stability: Float64Array.from(r.stability),
      stabilityP: Float64Array.from(r.stabilityP),
      stabilityPAdj: Float64Array.from(r.stabilityPAdj),
      isPlace: Uint8Array.from(r.isPlace),
      nFields: Uint32Array.from(r.nFields),
      fields: parseFields(r.fields),
      occupancyS: Float64Array.from(r.occupancyS),
      rateMaps: Float64Array.from(r.rateMaps),
      rateMapsA: Float64Array.from(r.rateMapsA),
      rateMapsB: Float64Array.from(r.rateMapsB),
    };
  } finally {
    r.free();
  }
}

/** Answer one request (the WASM module must be initialised). */
export function handle<T extends CabanaMessage['type']>(
  m: Extract<CabanaMessage, { type: T }>,
  onProgress?: (p: PlaceProgress) => void,
): CabanaReplies[T];
export function handle(
  m: CabanaMessage,
  onProgress?: (p: PlaceProgress) => void,
): CabanaReplies[CabanaMessage['type']] {
  switch (m.type) {
    case 'preprocess':
      return runPreprocess(m.neuralT, m.series, m.params);
    case 'qc':
      return runQc(m.series, m.params);
    case 'toNeural':
      return Float64Array.from(cameraToNeural(m.cameraT, m.params));
    case 'place':
      return runPlace(m, onProgress);
    case 'version':
      return cabanaVersion();
  }
}

export { initCabanaWasm };
