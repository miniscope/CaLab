import { errMsg } from '@calab/core';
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
  pethEventPlan,
  pethLabelEvents,
  statesFromBouts,
  statesFromLabels,
  cabanaVersion,
  cameraToNeural,
  cleanBouts,
  placeAnalysisId,
  initCabanaWasm,
  placeCells,
  positionQc,
  timingReport,
  cameraCoverage,
  clockProgress,
  annotationQc,
  frameAgreement,
  labelRegistry,
  markersOutside,
  preprocessBehavior,
  rngVersion,
} from './cabana-wasm.ts';
import { parseFields, type PlaceResults } from './place-results.ts';
import type {
  AurocComparisonResult,
  AurocResults,
  BoutShuffle,
  SpeedMatch,
} from './auroc-results.ts';
import type { PethResults } from './peth-results.ts';
import type {
  AurocRequest,
  PethEventCount,
  PethEventsRequest,
  PethRequest,
  CabanaMessage,
  CabanaReplies,
  PlaceProgress,
  PlaceRequest,
  PositionQcResult,
  PositionSeries,
  PreprocessInfo,
  PreprocessedArrays,
  CleanedBouts,
  CameraCoverage,
  ClockProgress,
  TimingChecks,
  TimingReport,
  AnnotationQc,
  BehaviorQcRequest,
  BehaviorQcResult,
  FrameAgreement,
  LabelEntry,
} from '../workers/cabana-types.ts';

/** Behavior onto the neural frames (`preprocessBehavior`). */
export function runPreprocess(
  neuralT: Float64Array,
  s: PositionSeries,
  params: string,
): PreprocessedArrays {
  const r = preprocessBehavior(
    neuralT,
    s.cameraT,
    s.x,
    s.y,
    s.units,
    params,
    s.frames ?? undefined,
  );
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

/** A check's JSON result, or its error text: one check that cannot run does not hide the others. */
function attempt<T>(run: () => string): T | { error: string } {
  try {
    return JSON.parse(run()) as T;
  } catch (e) {
    return { error: errMsg(e) };
  }
}

/**
 * The timing checks: dropped frames and jitter of each clock's own frame times, and, with camera
 * times on the neural clock, how much of the recording the camera covers and both clocks' progress.
 */
export function runTiming(
  neuralT: Float64Array,
  cameraT: Float64Array | null,
  cameraOnNeural: Float64Array | null,
): TimingChecks {
  return {
    neural: attempt<TimingReport>(() => timingReport(neuralT)),
    camera: cameraT ? attempt<TimingReport>(() => timingReport(cameraT)) : null,
    coverage: cameraOnNeural
      ? attempt<CameraCoverage>(() => cameraCoverage(neuralT, cameraOnNeural))
      : null,
    progress: cameraOnNeural
      ? (JSON.parse(clockProgress(neuralT, cameraOnNeural)) as ClockProgress)
      : null,
  };
}

/**
 * The behavior checks: each annotation file's epochs (CaBaNA's default limits), markers outside the
 * recording, binary frame-label columns against the categorical ones, and the labels this blocks.
 */
export function runBehaviorQc(q: BehaviorQcRequest): BehaviorQcResult {
  const f = q.frameLabels;
  const agreements = f
    ? attempt<FrameAgreement[]>(() =>
        frameAgreement(f.frames, JSON.stringify(f.binary), JSON.stringify(f.categorical)),
      )
    : [];
  return {
    epochs: q.epochs.map((e) => ({
      name: e.name,
      qc: attempt<AnnotationQc>(() => annotationQc(e.labels, e.starts, e.stops, q.durationS, '{}')),
    })),
    markers: q.markers.map((m) => ({
      name: m.name,
      outside: JSON.parse(markersOutside(m.times, 0, q.durationS)) as number[],
    })),
    agreements,
    labels: attempt<LabelEntry[]>(() =>
      labelRegistry(
        JSON.stringify(q.labels),
        JSON.stringify('error' in agreements ? [] : agreements),
      ),
    ),
  };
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
      smoothNote: r.smoothNote,
      binCm: r.binCm,
      gridNx: r.gridNx,
      gridNy: r.gridNy,
      minShiftFrames: r.minShiftFrames,
      minShiftS: r.minShiftS,
      minShiftNote: r.minShiftNote,
      nShuffles: r.nShuffles,
      planHash: r.planHash.toString(),
      cellsNonfinite: r.cellsNonfinite,
      information: Float64Array.from(r.information),
      informationP: Float64Array.from(r.informationP),
      informationPAdj: Float64Array.from(r.informationPAdj),
      stability: Float64Array.from(r.stability),
      stabilityP: Float64Array.from(r.stabilityP),
      stabilityPAdj: Float64Array.from(r.stabilityPAdj),
      fieldRatio: Float64Array.from(r.fieldRatio),
      fieldP: Float64Array.from(r.fieldP),
      fieldPAdj: Float64Array.from(r.fieldPAdj),
      informationBiasCorrected: Float64Array.from(r.informationBiasCorrected),
      stabilityBiasCorrected: Float64Array.from(r.stabilityBiasCorrected),
      fieldBiasCorrected: Float64Array.from(r.fieldBiasCorrected),
      nFramesUsed: r.nFramesUsed,
      nEventsUsed: Float64Array.from(r.nEventsUsed),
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
          n_left_out: number;
          defined: boolean;
          n_shuffles: number;
          speed_ks: number | null;
          speed_confound_warn: boolean;
          speed_unmatched?: boolean;
        };
        comparisons.push({
          name: r.name(j),
          nPos: info.n_pos,
          nNeg: info.n_neg,
          nPairs: info.n_pairs,
          nLeftOut: info.n_left_out,
          defined: info.defined,
          nShuffles: info.n_shuffles,
          planHash: r.planHash(j).toString(),
          speedKs: info.speed_ks,
          speedConfoundWarn: info.speed_confound_warn,
          speedUnmatched: info.speed_unmatched ?? false,
          auroc: Float64Array.from(r.auroc(j)),
          p: Float64Array.from(r.p(j)),
          pAdj: Float64Array.from(r.pAdj(j)),
          selective: Int8Array.from(r.selective(j)),
          tiedPairs: Float64Array.from(r.tiedPairs(j)),
          nullMean: Float64Array.from(r.nullMean(j)),
          nullSd: Float64Array.from(r.nullSd(j)),
          correctedMagnitude: Float64Array.from(r.correctedMagnitude(j)),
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
        minShiftS: r.minShiftS,
        minShiftNote: r.minShiftNote,
        speedMatch: JSON.parse(r.speedMatchJson) as SpeedMatch | null,
        boutShuffle: JSON.parse(r.boutShuffleJson) as BoutShuffle | null,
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
  const { times, nShort, nClose } = eventTimes(q.events, q.neuralT, q.params);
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
      nClose,
      eventFrames: Uint32Array.from(r.eventFrames),
      enoughEvents: r.enoughEvents,
      minShiftFrames: r.minShiftFrames,
      minShiftS: r.minShiftS,
      minShiftNote: r.minShiftNote,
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
      modulationIndex: Float64Array.from(r.modulationIndex),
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

/**
 * Event times (s, neural clock) of one event choice, and the epochs or label runs too short or too close to the previous one to
 * give one: what {@link runPeth} passes to the analysis.
 */
function eventTimes(
  e: PethRequest['events'],
  neuralT: Float64Array,
  paramsJson: string,
): { times: Float64Array; nShort: number; nClose: number } {
  if (e.kind === 'times') return { times: e.times, nShort: 0, nClose: 0 };
  const { min_epoch_s: minEpochS, min_gap_s: minGapS } = (
    JSON.parse(paramsJson) as { peth: { min_epoch_s: number; min_gap_s: number } }
  ).peth;
  const found =
    e.kind === 'epochs'
      ? pethEpochEvents(e.starts, e.stops, e.edge, minEpochS, minGapS)
      : labelEvents(neuralT, e, paramsJson);
  try {
    return { times: Float64Array.from(found.times), nShort: found.nShort, nClose: found.nClose };
  } finally {
    found.free();
  }
}

/** The events a PETH run would keep for each event choice of `q` (`pethEventPlan`). */
export function runPethEvents(q: PethEventsRequest): PethEventCount[] {
  return q.events.map((e) => {
    const { times, nShort, nClose } = eventTimes(e, q.neuralT, q.params);
    const plan = pethEventPlan(times, q.neuralT, q.params);
    try {
      return {
        given: times.length,
        short: nShort,
        close: nClose,
        outside: plan.nOutside,
        edge: plan.nEdge,
        overlap: plan.nOverlap,
        aligned: Uint32Array.from(plan.aligned),
        kept: Uint32Array.from(plan.kept),
        enoughEvents: plan.enoughEvents,
      };
    } finally {
      plan.free();
    }
  });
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
  const { min_epoch_s: minEpochS, min_gap_s: minGapS } = (
    JSON.parse(paramsJson) as { peth: { min_epoch_s: number; min_gap_s: number } }
  ).peth;
  const states = statesFromLabels(neuralT, 2, e.sampleT, e.labels, false, paramsJson);
  try {
    return pethLabelEvents(
      states.member().subarray(0, neuralT.length),
      neuralT,
      e.edge,
      minEpochS,
      minGapS,
    );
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
    case 'cleanBouts':
      return JSON.parse(cleanBouts(m.labels, m.starts, m.stops, m.params)) as CleanedBouts;
    case 'toNeural':
      return Float64Array.from(cameraToNeural(m.cameraT, m.params));
    case 'behaviorQc':
      return runBehaviorQc(m);
    case 'timing':
      return runTiming(m.neuralT, m.cameraT, m.cameraOnNeural);
    case 'place':
      return runPlace(m, onProgress);
    case 'auroc':
      return runAuroc(m, onProgress);
    case 'peth':
      return runPeth(m, onProgress);
    case 'pethEvents':
      return runPethEvents(m);
    case 'version':
      return cabanaVersion();
  }
}

export { initCabanaWasm };
