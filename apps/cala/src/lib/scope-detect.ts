/**
 * Which microscope a recording comes from, from what it says about its device: the Miniscope
 * DAQ's `metaData.json` (`deviceType`, e.g. `Miniscope_V4_BNO` or `Miniscope_V3`; `deviceName`)
 * or a live source's hello (its device type and name). Only a model named outright counts: a
 * Miniscope version (`Miniscope V4`, `Miniscope_V3`, ...) or the sensor (`Python480`,
 * `MT9V032`). `deviceName` defaults to "Miniscope" and says nothing; the frame size is not used
 * (a cropped ROI is any size).
 *
 * A detected microscope fills its preset's values at binning 1 (a frame narrower than the sensor
 * is taken as a crop, as for the assumed microscope), below every layer that sets the optics
 * (`createParamLayers`); with none, Miniscope V4 is assumed (`assumedPreset`). Picking the preset
 * by hand gives its binning rule instead (the sensor width over the frame width when that is
 * within 3 % of a whole number ≥ 2, else 1: `binnedFraction` in `param-layers.ts`).
 */
import { scopePreset, type ScopePreset } from '../params/presets.ts';
import type { DeviceIdentity } from './flat-field.ts';
import type { ParamsLayer } from './run-params.ts';

/** A microscope named by the recording. */
export interface ScopeDetection {
  preset: ScopePreset;
  /** The values it sets: the preset's, at binning 1. */
  layer: ParamsLayer;
  /** What named it, for the setup page: `deviceType "Miniscope_V4_BNO" in metaData.json`. */
  evidence: string;
}

/** What a recording says about its device. */
export interface ScopeClues {
  device?: DeviceIdentity;
  /** A live source's name. */
  liveName?: string;
  /** A live stream (the clues come from its hello, not from metaData.json). */
  live?: boolean;
}

/** Preset id → the model strings that name it (matched on lower-cased text, separators as spaces). */
const RULES: readonly { id: string; pattern: RegExp }[] = [
  { id: 'miniscope-v4', pattern: /\bminiscope v ?4\b|\bpython ?480\b/ },
  { id: 'miniscope-v3', pattern: /\bminiscope v ?3\b|\bmt9v032\b/ },
  // The Miniscope Zero has no rule: the `deviceType` of a raw Zero recording is not known, and its
  // sensor name (Python480) is the V4's. Detection is one more entry here with that string.
];

/** The preset id `text` names (null: none, or more than one). */
export function scopeIdFromText(text: string): string | null {
  const t = text.toLowerCase().replace(/[_\-./]+/g, ' ');
  const hits = RULES.filter((r) => r.pattern.test(t)).map((r) => r.id);
  return hits.length === 1 ? hits[0] : null;
}

/** The microscope a recording names (null: it names none). */
export function detectScope(clues: ScopeClues | null | undefined): ScopeDetection | null {
  if (!clues) return null;
  const where = clues.live ? "the live source's hello" : 'metaData.json';
  const fields: [string, string | undefined][] = [
    ['deviceType', clues.device?.deviceType],
    ['deviceName', clues.device?.deviceName],
    ['name', clues.liveName],
  ];
  for (const [key, value] of fields) {
    if (!value) continue;
    const id = scopeIdFromText(value);
    const preset = id ? scopePreset(id) : undefined;
    if (preset)
      return {
        preset,
        layer: { ...preset.layer, optics: { ...preset.layer.optics, binning: 1 } },
        evidence: `${key} "${value}" in ${where}`,
      };
  }
  return null;
}

/**
 * The microscope every recording of a project names (null: none names one, or they differ; a
 * recording not yet probed is skipped). Each session's run detects its own at its start.
 */
export function sharedScope(
  clues: readonly (ScopeClues | null | undefined)[],
): ScopeDetection | null {
  const known = clues.filter((c): c is ScopeClues => c != null);
  if (known.length === 0) return null;
  const found = known.map(detectScope);
  const first = found[0];
  if (!first) return null;
  return found.every((d) => d?.preset.id === first.preset.id) ? first : null;
}

/** What a frame source's info says about its device. */
export function cluesOf(
  info: { device?: DeviceIdentity; live?: { name?: string } } | null | undefined,
): ScopeClues | null {
  if (!info) return null;
  return {
    ...(info.device ? { device: info.device } : {}),
    ...(info.live?.name ? { liveName: info.live.name } : {}),
    ...(info.live ? { live: true } : {}),
  };
}
