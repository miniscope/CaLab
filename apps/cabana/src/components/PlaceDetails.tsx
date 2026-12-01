import type { Component } from 'solid-js';
import { For, Show } from 'solid-js';
import type { PlaceRunView } from '../lib/place-store.ts';

/** The run record: what the run read, the numbers that make it reproducible, and warnings. */
export const PlaceDetails: Component<{ run: PlaceRunView }> = (props) => {
  const rec = () => props.run.record;
  const rows = (): [string, string][] => [
    ['Seed', String(rec().seed)],
    ['Shuffles', String(rec().n_shuffles)],
    ['Null plan hash', rec().plan_hash],
    ['Analysis id', String(rec().analysis_id)],
    ['Smallest shift', `${rec().min_shift_frames} frames`],
    ['Smoothing width', `${rec().sigma_cm} cm`],
    ['Bin size', `${rec().bin_cm} cm`],
    ['Activity', rec().activity_source],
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
  return (
    <div class="place-details" data-testid="place-details">
      <table>
        <tbody>
          <For each={rows()}>
            {([k, v]) => (
              <tr>
                <th>{k}</th>
                <td>{v}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <Show when={rec().warnings.length > 0}>
        <ul data-testid="place-warnings">
          <For each={rec().warnings}>{(w) => <li>{w}</li>}</For>
        </ul>
      </Show>
    </div>
  );
};
