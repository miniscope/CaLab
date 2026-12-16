/**
 * A session's QC record: which checks were reviewed, which sections were continued without fixing,
 * and the position jumps looked at and kept. Saved as `calab-project/qc/<session>.json` with the keys
 * of the `qc` section of CaBaNA's `processing.yaml`, so the two files mean the same thing.
 *
 * Limits and excluded frames are not in the record: they are settings (`qc.*`,
 * `preprocess.tracking.exclude_frames`) and reach every run that way. `cabana-processing.ts` reads
 * a CaBaNA `processing.yaml` into both parts; the app never writes that file.
 */
import { REVIEW_BOXES, type ReviewBox } from './review-marks.ts';

export interface QcRecord {
  /** CaBaNA's QC test ids (`position`, `cells`, ...), as `processing.yaml` writes them. */
  reviewed: string[];
  /** CaBaNA's sections (`position`, `annotations`, `cells`, `decon`). */
  continued_without_fixing: string[];
  /** Camera frame numbers of jumps looked at and kept. */
  position_jumps: { kept_frames: number[] };
}

export const emptyRecord = (): QcRecord => ({
  reviewed: [],
  continued_without_fixing: [],
  position_jumps: { kept_frames: [] },
});

/** The CaBaNA tests each box of the Data visualization page covers. */
export const BOX_TESTS: Record<ReviewBox, readonly string[]> = {
  footprints: ['footprints'],
  neural: ['cells', 'decon'],
  arena: ['position'],
  behavior: ['zone_annotations', 'behavior_annotations'],
};

/** The record's path below `calab-project/`, named as run artifacts name sessions. */
export const recordPath = (session: string): string =>
  `qc/${session === '.' ? '_root' : session.replace(/\//g, '__')}.json`;

/** The boxes whose tests are all reviewed. */
export const boxesOf = (r: QcRecord): ReviewBox[] =>
  REVIEW_BOXES.filter((b) => BOX_TESTS[b].every((t) => r.reviewed.includes(t)));

/** `r` with the tests of `boxes` reviewed and those of the other boxes not; unknown ids are kept. */
export function withBoxes(r: QcRecord, boxes: readonly ReviewBox[]): QcRecord {
  const known = new Set(Object.values(BOX_TESTS).flat());
  const tests = boxes.flatMap((b) => BOX_TESTS[b]);
  return { ...r, reviewed: [...r.reviewed.filter((t) => !known.has(t)), ...tests] };
}

/** The record as written: short arrays on one line. */
export const recordText = (r: QcRecord): string =>
  JSON.stringify(r, null, 2).replace(
    /\[\s+([^[\]{}]*?)\s+\]/g,
    (_, inner: string) => `[${inner.split(/,\s+/).join(', ')}]`,
  ) + '\n';

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
export const ints = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [];

/** A saved record, read leniently: anything missing or of the wrong type is empty. */
export function parseRecord(raw: unknown): QcRecord {
  const r = isObj(raw) ? raw : {};
  const jumps = isObj(r.position_jumps) ? r.position_jumps : {};
  return {
    reviewed: strings(r.reviewed),
    continued_without_fixing: strings(r.continued_without_fixing),
    position_jumps: { kept_frames: ints(jumps.kept_frames) },
  };
}
