/**
 * The behavior checks' inputs from a prepared session: epochs and markers on the neural clock,
 * shifted so the first neural frame is 0, and the frame-label columns with their frame numbers.
 */
import type { BehaviorQcRequest } from '../workers/cabana-types.ts';
import type { NeuralEpochSet, NeuralMarkerSet, NeuralFrameLabels } from './prepare-behavior.ts';

type Count = { name: string; count: number };

/** How often each label appears, in order of first appearance. */
function counts(labels: Iterable<string>): Count[] {
  const m = new Map<string, number>();
  for (const l of labels) m.set(l, (m.get(l) ?? 0) + 1);
  return [...m].map(([name, count]) => ({ name, count }));
}

export function behaviorQcRequest(
  neuralT: ArrayLike<number>,
  epochs: NeuralEpochSet[],
  markers: NeuralMarkerSet[],
  frameLabels: NeuralFrameLabels | null,
): BehaviorQcRequest {
  const t0 = neuralT[0];
  const shift = (v: number) => v - t0;
  const binary = frameLabels?.columns.filter((c) => c.kind === 'binary') ?? [];
  const categorical = frameLabels?.columns.filter((c) => c.kind === 'categorical') ?? [];
  const asNum = (v: number | string | null) => (typeof v === 'number' ? v : null);
  const asStr = (v: number | string | null) => (v === null ? null : String(v));
  const labels: object[] = [
    ...epochs.map((e) => ({
      source: 'epochs',
      file: e.name,
      slot: e.name,
      labels: counts(e.bouts.map((b) => b.label)),
    })),
    ...markers.map((m) => ({
      source: 'markers',
      file: m.name,
      slot: m.name,
      labels: counts(m.events.map((v) => v.label)),
    })),
  ];
  if (binary.length)
    labels.push({
      source: 'frame_binary',
      file: 'frame labels',
      slot: 'frame labels',
      labels: binary.map((c) => ({ name: c.name, count: c.values.filter((v) => v === 1).length })),
    });
  if (categorical.length)
    labels.push({
      source: 'frame_categorical',
      file: 'frame labels',
      slot: 'frame labels',
      labels: counts(
        categorical.flatMap((c) => c.values.filter((v) => v !== null && v !== '').map(String)),
      ),
    });
  return {
    epochs: epochs.map((e) => ({
      name: e.name,
      labels: e.bouts.map((b) => b.label),
      starts: Float64Array.from(e.bouts, (b) => shift(b.start_s)),
      stops: Float64Array.from(e.bouts, (b) => shift(b.stop_s)),
    })),
    durationS: neuralT[neuralT.length - 1] - t0,
    markers: markers.map((m) => ({
      name: m.name,
      times: Float64Array.from(m.events, (v) => shift(v.time_s)),
    })),
    frameLabels:
      frameLabels && binary.length && categorical.length
        ? {
            frames: Int32Array.from(frameLabels.frames),
            binary: binary.map((c) => [c.name, c.values.map(asNum)]),
            categorical: categorical.map((c) => c.values.map(asStr)),
          }
        : null,
    labels,
  };
}
