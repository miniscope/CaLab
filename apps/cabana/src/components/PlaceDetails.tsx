import type { Component } from 'solid-js';
import { signalText } from '../lib/run-file.ts';
import type { PlaceRunView } from '../lib/place-store.ts';
import { correctionText, shiftRows } from '../lib/run-file.ts';
import { RunDetails } from './RunWorkspace.tsx';

/** The bias-corrected median with what it is for: information rises with event count alone. */
const biasText = (v: number | null): string =>
  v === null
    ? 'not defined'
    : `${v.toPrecision(3)} bits (the value to compare between groups: information rises with the number of events alone)`;

/** The run record: what the run read, the numbers that make it reproducible, and warnings. */
export const PlaceDetails: Component<{ run: PlaceRunView }> = (props) => {
  const rec = () => props.run.record;
  const correction = () => (props.run.params as { place: { correction: string } }).place.correction;
  const rows = (): [string, string][] => [
    ['Seed', String(rec().seed)],
    ['Shuffles', String(rec().n_shuffles)],
    ['Null plan hash', rec().plan_hash],
    ['Analysis id', String(rec().analysis_id)],
    ...shiftRows(rec(), `${rec().min_shift_frames} frames`),
    ['Correction', correctionText(correction())],
    ['Smoothing width', `${rec().sigma_cm} cm`],
    ...(rec().smooth_note ? [['Smoothing rule', rec().smooth_note] as [string, string]] : []),
    ['Bin size', `${rec().bin_cm} cm`],
    ['Neural data', signalText(rec().activity_source)],
    ['Cells', String(rec().cells)],
    ['Cells with a non-finite sample', String(rec().cells_nonfinite)],
    ['Frames', String(rec().frames)],
    ['Frames moving', String(rec().frames_moving)],
    ...(rec().n_frames_used === undefined
      ? []
      : [['Frames used (moving, in a bin)', String(rec().n_frames_used)] as [string, string]]),
    ['Place cells', String(rec().place_cells)],
    ...(rec().median_information_bias_corrected === undefined
      ? []
      : [
          [
            'Median information minus null mean',
            biasText(rec().median_information_bias_corrected ?? null),
          ] as [string, string],
        ]),
    ['Core version', rec().core_version],
    ['Random stream version', String(rec().rng_version)],
    ['Run', props.run.savedAs ?? 'not saved into the project'],
  ];
  return <RunDetails testid="place" rows={rows()} warnings={rec().warnings} />;
};
