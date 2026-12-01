/**
 * The CaBaNA WASM calls as plain functions of typed arrays, run in whichever thread loaded the
 * module (the worker; tests call them directly). The logic is in `crates/cabana`; nothing is
 * computed here.
 */
import {
  aurocAnalysisId,
  aurocCells,
  peth,
  pethAnalysisId,
  pethEpochEvents,
  pethLabelEvents,
  statesFromBouts,
  statesFromLabels,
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
import type { AurocComparisonResult, AurocResults } from './auroc-results.ts';
import type { PethResults } from './peth-results.ts';
import type {
  AurocRequest,
  PethRequest,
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

/** The auROC analysis of one session (`aurocCells`): states built from bouts or labels, then every comparison `auroc` asks for. */
export function runAuroc(q: AurocRequest, onProgress?: (p: PlaceProgress) => void): AurocResults {
  const s = q.states;
  const states =
    s.kind === 'bouts'
      ? statesFromBouts(q.frameT, s.nStates, s.boutState, s.boutStart, s.boutStop, false, q.params)
      : statesFromLabels(q.frameT, s.nStates, s.sampleT, s.labels, false, q.params);
  try {
    const r = aurocCells(
      q.activity,
      q.nCells,
      q.fsHz,
      states,
      q.stateNames,
      q.speed ?? undefined,
      q.params,
      aurocAnalysisId(),
      onProgress ? (done: number, total: number) => void onProgress({ done, total }) : undefined,
    );
    try {
      const comparisons: AurocComparisonResult[] = [];
      for (let j = 0; j < r.nComparisons; j++) {
        const info = JSON.parse(r.infoJson(j)) as {
          n_pos: number;
          n_neg: number;
          n_pairs: number;
          defined: boolean;
          n_shuffles: number;
          speed_ks: number | null;
          speed_confound_warn: boolean;
        };
        comparisons.push({
          name: r.name(j),
          nPos: info.n_pos,
          nNeg: info.n_neg,
          nPairs: info.n_pairs,
          defined: info.defined,
          nShuffles: info.n_shuffles,
          planHash: r.planHash(j).toString(),
          speedKs: info.speed_ks,
          speedConfoundWarn: info.speed_confound_warn,
          auroc: Float64Array.from(r.auroc(j)),
          p: Float64Array.from(r.p(j)),
          pAdj: Float64Array.from(r.pAdj(j)),
          selective: Int8Array.from(r.selective(j)),
        });
      }
      return {
        analysis: aurocAnalysisId(),
        coreVersion: cabanaVersion(),
        rngVersion: rngVersion(),
        framesPerBin: r.framesPerBin,
        nSamples: r.nSamples,
        nMixedDropped: r.nMixedDropped,
        minShiftSamples: r.minShiftSamples,
        comparisons,
        stateNames: q.stateNames,
        nFrames: states.nFrames,
        member: states.member(),
        scored: states.scored(),
      };
    } finally {
      r.free();
    }
  } finally {
    states.free();
  }
}

/** The PETH analysis of one event set (`peth`); the events come from times, epochs or a label's runs. */
export function runPeth(q: PethRequest, onProgress?: (p: PlaceProgress) => void): PethResults {
  const params = JSON.parse(q.params) as { peth: { min_epoch_s: number } };
  const e = q.events;
  let times: Float64Array;
  let nShort = 0;
  if (e.kind === 'times') times = e.times;
  else {
    const found =
      e.kind === 'epochs'
        ? pethEpochEvents(e.starts, e.stops, e.edge, params.peth.min_epoch_s)
        : labelEvents(q.neuralT, e, q.params);
    try {
      times = Float64Array.from(found.times);
      nShort = found.nShort;
    } finally {
      found.free();
    }
  }
  const r = peth(
    q.activity,
    q.nCells,
    q.neuralT,
    times,
    q.params,
    pethAnalysisId(),
    onProgress ? (done: number, total: number) => void onProgress({ done, total }) : undefined,
  );
  try {
    return {
      analysis: pethAnalysisId(),
      coreVersion: cabanaVersion(),
      rngVersion: rngVersion(),
      fsHz: r.fsHz,
      nBins: r.nBins,
      binTimesS: Float64Array.from(r.binTimesS),
      nEventsGiven: r.nEventsGiven,
      nOutside: r.nOutside,
      nEdge: r.nEdge,
      nOverlap: r.nOverlap,
      nShort,
      eventFrames: Uint32Array.from(r.eventFrames),
      enoughEvents: r.enoughEvents,
      minShiftFrames: r.minShiftFrames,
      nShuffles: pethShuffles(q.params),
      planHash: r.planHash.toString(),
      periodS: r.periodS,
      baselineGapS: r.baselineGapS,
      response: Float64Array.from(r.response),
      responseT: Float64Array.from(r.responseT),
      responseP: Float64Array.from(r.responseP),
      responsePAdj: Float64Array.from(r.responsePAdj),
      responsive: Uint8Array.from(r.responsive),
      responseNullMean: Float64Array.from(r.responseNullMean),
      responseNullSd: Float64Array.from(r.responseNullSd),
      trialDiffs: Float64Array.from(r.trialDiffs),
      curve: Float64Array.from(r.curve),
      curveSem: Float64Array.from(r.curveSem),
      nullMean: Float64Array.from(r.nullMean),
      bandLo: Float64Array.from(r.bandLo),
      bandHi: Float64Array.from(r.bandHi),
      simThreshold: Float64Array.from(r.simThreshold),
      latencyS: Float64Array.from(r.latencyS),
      latencySign: Int8Array.from(r.latencySign),
    };
  } finally {
    r.free();
  }
}

/** The shuffles of a run: `null.n_shuffles` of the params. */
function pethShuffles(params: string): number {
  return (JSON.parse(params) as { null: { n_shuffles: number } }).null.n_shuffles;
}

/** Event times from the runs of a label on the neural frames: label 0 is "on", 1 another value. */
function labelEvents(
  neuralT: Float64Array,
  e: { sampleT: Float64Array; labels: Int32Array; edge: 0 | 1 },
  paramsJson: string,
) {
  const minEpochS = (JSON.parse(paramsJson) as { peth: { min_epoch_s: number } }).peth.min_epoch_s;
  const states = statesFromLabels(neuralT, 2, e.sampleT, e.labels, false, paramsJson);
  try {
    return pethLabelEvents(states.member().subarray(0, neuralT.length), neuralT, e.edge, minEpochS);
  } finally {
    states.free();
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
    case 'auroc':
      return runAuroc(m, onProgress);
    case 'peth':
      return runPeth(m, onProgress);
    case 'version':
      return cabanaVersion();
  }
}

export { initCabanaWasm };
