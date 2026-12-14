/**
 * The analyses of the Analysis step, one descriptor each: what the card, the Configure pop-up,
 * the Results page and the Results window read. Each descriptor wraps the analysis's store;
 * nothing here computes a statistic.
 */
import { createMemo } from 'solid-js';
import type { RunFile } from '@calab/project';
import type { RunOptions, RunState } from './run-slot.ts';
import { load, prepared } from './project-store.ts';
import { params } from './settings-store.ts';
import {
  cancelPlaceRun,
  openSavedRun,
  placeRun,
  placeState,
  readPlaceRunInfo,
  runBlock,
  savedRuns,
  startPlaceRun,
  INFORMATION_ONLY_WARNING,
} from './place-store.ts';
import {
  aurocBlock,
  aurocLiveWarnings,
  aurocRun,
  aurocSavedRuns,
  aurocState,
  cancelAurocRun,
  openSavedAurocRun,
  readAurocRunInfo,
  startAurocRun,
  statesSpec,
} from './auroc-store.ts';
import {
  cancelPethRun,
  eventSpec,
  openSavedPethRun,
  pethBlock,
  pethLiveWarnings,
  pethRun,
  pethSavedRuns,
  pethState,
  readPethRunInfo,
  startPethRun,
} from './peth-store.ts';
import { epochSets, labelColumns, markerSets } from './behavior-sources.ts';
import { runStatus, type RunChoice, type RunStatus } from './run-status.ts';
import type { HeadlineRecord } from './headline.ts';
import type { NeuralSignal } from './session-data.ts';

/** The analyses, in the order of the Analysis page and of "Run selected". */
export const ANALYSIS_IDS = ['place', 'auroc', 'peth'] as const;
export type AnalysisId = (typeof ANALYSIS_IDS)[number];

/** One section of the Configure pop-up: a schema block (or part of one) or a choice of inputs. */
export interface ConfigSection {
  id: string;
  title: string;
  /** JSON pointers of the schema fields the section shows; empty for a choice of inputs. */
  prefixes: readonly string[];
}

/** An input an analysis reads, as a chip on its card. */
export interface InputChip {
  label: string;
  ok: boolean;
}

/** What the chips read about the open session. */
export interface ChipFacts {
  /** The activity's kind (`CaDecon deconvolved events`, `cala traces`, ...), or null without one. */
  activity: string | null;
  /** The activity's signal, or null without one. */
  signal: NeuralSignal | null;
  position: boolean;
  /** True when the position is in cm (the arena's scale is known). */
  arenaScale: boolean;
  /** Epoch sets plus label columns. */
  stateSources: number;
  /** Marker sets, epoch sets and label columns. */
  eventSources: number;
}

/** The inputs analysis `id` reads, each found or not. */
export function inputChips(id: AnalysisId, f: ChipFacts): InputChip[] {
  const neural = { label: f.activity ?? 'Neural data', ok: f.activity !== null };
  switch (id) {
    case 'place':
      return [
        // Place cells need deconvolved events: traces leave the chip missing.
        f.signal === 'events' ? neural : { label: 'Deconvolved events', ok: false },
        { label: 'Position', ok: f.position },
        { label: 'Arena scale', ok: f.arenaScale },
      ];
    case 'auroc':
      return [neural, { label: 'Behaviors (epochs or frame labels)', ok: f.stateSources > 0 }];
    case 'peth':
      return [
        neural,
        {
          label: 'Time markers (markers, epoch onsets and offsets, or frame labels)',
          ok: f.eventSources > 0,
        },
      ];
  }
}

/** A saved run as the Results page and the window list it. */
export interface RunSummary {
  run: string;
  created: string;
  params: Record<string, unknown>;
  record: HeadlineRecord & Record<string, unknown>;
}

/** The shown run of an analysis, whatever its type, as the shared parts read it. */
export interface ShownRun {
  params: Record<string, unknown>;
  record: HeadlineRecord & { warnings: string[] } & Record<string, unknown>;
  started: string;
  savedAs: string | null;
  quickLook?: boolean;
  session: string;
}

/** Everything the shared parts know about one analysis. */
export interface AnalysisDef {
  id: AnalysisId;
  title: string;
  /** One sentence: what the analysis finds. */
  purpose: string;
  sections: readonly ConfigSection[];
  /** JSON pointers whose change makes a run of this analysis need a rerun. */
  deps: readonly string[];
  state: () => RunState;
  /** Why a run cannot start now, or null. */
  block: () => string | null;
  /** Warnings that apply to the settings and session now. */
  liveWarnings: () => string[];
  start: (o?: RunOptions) => Promise<void>;
  cancel: () => void;
  run: () => ShownRun | null;
  saved: () => { run: string; path: string }[];
  openSaved: (runId: string) => Promise<void>;
  readRunInfo: (runId: string) => Promise<RunFile>;
  /** The choices outside the settings a run made (states, events), as a record holds them. */
  choiceOf: (record: Record<string, unknown>) => RunChoice | null;
}

const SHARED_SECTIONS: ConfigSection[] = [
  { id: 'null', title: 'Shuffles', prefixes: ['/null'] },
  { id: 'inference', title: 'Inference', prefixes: ['/inference'] },
];

const asShown = (r: unknown) => r as ShownRun | null;

/** The analyses' descriptors, by id. */
export const ANALYSES: Record<AnalysisId, AnalysisDef> = {
  place: {
    id: 'place',
    title: 'Place cells',
    purpose:
      'Finds cells whose neural signal carries information about position and keeps the same map across the session.',
    sections: [
      { id: 'place', title: 'Place cells', prefixes: ['/place', '/preprocess/grid/bin_cm'] },
      ...SHARED_SECTIONS,
    ],
    deps: ['/preprocess', '/null', '/inference', '/place'],
    state: placeState,
    block: runBlock,
    liveWarnings: () => (params().place.rule === 'information' ? [INFORMATION_ONLY_WARNING] : []),
    start: startPlaceRun,
    cancel: cancelPlaceRun,
    run: () => asShown(placeRun()),
    saved: savedRuns,
    openSaved: openSavedRun,
    readRunInfo: readPlaceRunInfo,
    choiceOf: () => null,
  },
  auroc: {
    id: 'auroc',
    title: 'auROC',
    purpose: 'Finds cells whose neural signal is higher or lower in one behavior than another.',
    sections: [
      { id: 'states', title: 'Behaviors', prefixes: [] },
      { id: 'auroc', title: 'auROC', prefixes: ['/auroc'] },
      ...SHARED_SECTIONS,
    ],
    deps: [
      '/preprocess/clock',
      '/preprocess/tracking',
      '/preprocess/speed',
      '/null',
      '/inference',
      '/auroc',
    ],
    state: aurocState,
    block: aurocBlock,
    liveWarnings: aurocLiveWarnings,
    start: startAurocRun,
    cancel: cancelAurocRun,
    run: () => asShown(aurocRun()),
    saved: aurocSavedRuns,
    openSaved: openSavedAurocRun,
    readRunInfo: readAurocRunInfo,
    choiceOf: (rec) => ({ label: 'Behaviors', ran: rec.states, now: statesSpec() }),
  },
  peth: {
    id: 'peth',
    title: 'PETH',
    purpose: 'Aligns each cell’s neural signal to time markers and tests its response after them.',
    sections: [
      { id: 'events', title: 'Time markers', prefixes: [] },
      { id: 'peth', title: 'Windows and response', prefixes: ['/peth'] },
      ...SHARED_SECTIONS,
    ],
    deps: ['/preprocess/clock', '/null', '/inference', '/peth'],
    state: pethState,
    block: pethBlock,
    liveWarnings: pethLiveWarnings,
    start: startPethRun,
    cancel: cancelPethRun,
    run: () => asShown(pethRun()),
    saved: pethSavedRuns,
    openSaved: openSavedPethRun,
    readRunInfo: readPethRunInfo,
    choiceOf: (rec) => ({ label: 'Time markers', ran: rec.events, now: eventSpec() }),
  },
};

/** The chips of every analysis for the open session. */
export const chipFacts = createMemo<ChipFacts>(() => {
  const l = load();
  const p = prepared();
  return {
    activity: l.state === 'ready' && l.activity ? l.activity.kind : null,
    signal: l.state === 'ready' && l.activity ? l.activity.signal : null,
    position: !!p?.pre,
    arenaScale: !!p?.pre,
    stateSources: p ? epochSets(p).length + labelColumns(p).length : 0,
    eventSources: p ? markerSets(p).length + epochSets(p).length + labelColumns(p).length : 0,
  };
});

/** True while any analysis runs: the analyses share one worker. */
export const anyRunning = (): boolean =>
  ANALYSIS_IDS.some((id) => ANALYSES[id].state().state === 'running');

/** Why analysis `id` cannot start now: its own reason, or another analysis using the worker. */
export function startBlock(id: AnalysisId): string | null {
  const own = ANALYSES[id].block();
  if (own) return own;
  const other = ANALYSIS_IDS.find((o) => o !== id && ANALYSES[o].state().state === 'running');
  return other ? `${ANALYSES[other].title} is running.` : null;
}

/** The status of a run of analysis `id` (its params, record and type) against what is in force. */
export function statusOf(
  id: AnalysisId,
  run: { params: Record<string, unknown>; record: Record<string, unknown>; quickLook?: boolean },
  inputsReplaced = false,
): RunStatus {
  const choice = ANALYSES[id].choiceOf(run.record);
  return runStatus({
    ran: run.params,
    now: params() as unknown as Record<string, unknown>,
    deps: ANALYSES[id].deps,
    quickLook: run.quickLook,
    choices: choice ? [choice] : [],
    inputsReplaced,
  });
}
