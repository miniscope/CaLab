/**
 * The selected session's saved runs of every analysis with their record and params, read from
 * their run files (not their results files), newest first; and the latest run of each analysis,
 * shown or saved, with its status against the settings in force.
 */
import { createMemo, createResource } from 'solid-js';
import { errMsg } from '@calab/core';
import { staleLinks } from '@calab/project';
import { opened } from './project-store.ts';
import {
  ANALYSES,
  ANALYSIS_IDS,
  statusOf,
  type AnalysisId,
  type RunSummary,
  type ShownRun,
} from './analyses.ts';
import type { RunStatus } from './run-status.ts';

/** Saved runs by analysis, newest first; a run whose file did not read is left out with a note. */
export interface SavedIndex {
  runs: Record<AnalysisId, RunSummary[]>;
  notes: string[];
}

const key = () =>
  ANALYSIS_IDS.map((id) =>
    ANALYSES[id]
      .saved()
      .map((r) => r.run)
      .join(','),
  ).join('|');

const [index] = createResource(key, async (): Promise<SavedIndex> => {
  const notes: string[] = [];
  const runs = {} as Record<AnalysisId, RunSummary[]>;
  for (const id of ANALYSIS_IDS) {
    runs[id] = [];
    for (const r of ANALYSES[id].saved()) {
      try {
        const f = await ANALYSES[id].readRunInfo(r.run);
        runs[id].push({
          run: r.run,
          created: f.run.created,
          params: f.config.resolved,
          record: f.record as RunSummary['record'],
        });
      } catch (e) {
        notes.push(errMsg(e));
      }
    }
  }
  return { runs, notes };
});

/** The saved runs of the selected session (empty until read). */
export const savedIndex = (): SavedIndex =>
  index.latest ?? { runs: { place: [], auroc: [], peth: [] }, notes: [] };

/** True when an input the saved run `runId` read was replaced since. */
export function inputsReplaced(runId: string): boolean {
  const p = opened();
  return p ? staleLinks(p.index, p.project.current, runId).length > 0 : false;
}

/** The latest run of an analysis, shown (not saved) or saved, with what the Results page shows. */
export interface LatestRun {
  /** Run id when saved, else null (the shown run, not saved). */
  run: string | null;
  created: string;
  nShuffles: number;
  quickLook: boolean;
  status: RunStatus;
  record: RunSummary['record'];
}

const fromShown = (id: AnalysisId, s: ShownRun): LatestRun => ({
  run: s.savedAs,
  created: s.started,
  nShuffles: s.record.n_shuffles,
  quickLook: s.quickLook === true,
  status: statusOf(id, s, s.savedAs ? inputsReplaced(s.savedAs) : false),
  record: s.record,
});

const fromSaved = (id: AnalysisId, s: RunSummary): LatestRun => ({
  run: s.run,
  created: s.created,
  nShuffles: s.record.n_shuffles,
  quickLook: false,
  status: statusOf(id, s, inputsReplaced(s.run)),
  record: s.record,
});

/** The latest run of each analysis: the shown run when it is newer than every saved one. */
export const latestRuns = createMemo<Record<AnalysisId, LatestRun | null>>(() => {
  const out = {} as Record<AnalysisId, LatestRun | null>;
  for (const id of ANALYSIS_IDS) {
    const shown = ANALYSES[id].run();
    const saved = savedIndex().runs[id][0] ?? null;
    out[id] =
      shown && (!saved || shown.started >= saved.created)
        ? fromShown(id, shown)
        : saved
          ? fromSaved(id, saved)
          : null;
  }
  return out;
});
