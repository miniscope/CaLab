import type { Component } from 'solid-js';
import type { PlaceRunView } from '../lib/place-store.ts';
import { RunDetails } from './RunWorkspace.tsx';

/** The run record: what the run read, the numbers that make it reproducible, and warnings. */
export const PlaceDetails: Component<{ run: PlaceRunView }> = (props) => {
  const rec = () => props.run.record;
  const shiftS = () => (props.run.params as { null: { min_shift_s: number } }).null.min_shift_s;
  const rows = (): [string, string][] => [
    ['Seed', String(rec().seed)],
    ['Shuffles', String(rec().n_shuffles)],
    ['Null plan hash', rec().plan_hash],
    ['Analysis id', String(rec().analysis_id)],
    ['Smallest shift', `${shiftS()} s (${rec().min_shift_frames} frames)`],
    ['Smoothing width', `${rec().sigma_cm} cm`],
    ['Bin size', `${rec().bin_cm} cm`],
    ['Neural data', rec().activity_source],
    ['Cells', String(rec().cells)],
    ['Cells with a non-finite sample', String(rec().cells_nonfinite)],
    ['Frames', String(rec().frames)],
    ['Frames moving', String(rec().frames_moving)],
    ['Negative samples read as 0', String(rec().negative_samples_clipped)],
    ['Place cells', String(rec().place_cells)],
    ['Core version', rec().core_version],
    ['Random stream version', String(rec().rng_version)],
    ['Run', props.run.savedAs ?? 'not saved into the project'],
  ];
  return <RunDetails testid="place" rows={rows()} warnings={rec().warnings} />;
};
