/**
 * A CaBaNA project's `processing.yaml`, read only: its QC review becomes the session's QC record
 * (`qc-record.ts`), its position limits and excluded frames become settings, and what this app does
 * not apply is listed as notes on the session.
 */
import { ints, isObj, parseRecord, strings, type QcRecord } from './qc-record.ts';

type Obj = Record<string, unknown>;

/** CaBaNA's limit names that are percents of this app's fractions. */
const PERCENT_LIMITS: Record<string, string> = {
  lostPct: 'max_lost_fraction',
  jumpPct: 'max_jump_fraction',
};

/** What a CaBaNA `processing.yaml` gives a session, and what of it is not applied. */
export interface FromProcessing {
  record: QcRecord;
  /** A partial CaBaNA params object: position limits and excluded frames. */
  settings: Record<string, unknown>;
  notes: string[];
}

/** Read the parsed `processing.yaml` of a CaBaNA project folder. */
export function fromProcessing(raw: unknown): FromProcessing {
  const data = isObj(raw) ? raw : {};
  const qc = isObj(data.qc) ? data.qc : {};
  const jumps = isObj(qc.position_jumps) ? qc.position_jumps : {};
  const limits = isObj(qc.limits) ? qc.limits : {};
  const settings: Obj = {};
  const qcParams: Obj = {};
  for (const [from, to] of Object.entries(PERCENT_LIMITS))
    if (typeof limits[from] === 'number') qcParams[to] = limits[from] / 100;
  if (typeof limits.max_speed_cm_s === 'number') qcParams.max_speed_cm_s = limits.max_speed_cm_s;
  if (Object.keys(qcParams).length) settings.qc = qcParams;
  const exclude = ints(jumps.exclude_frames);
  if (exclude.length) settings.preprocess = { tracking: { exclude_frames: exclude } };

  const notes: string[] = [];
  if (ints(qc.rejected_cells).length)
    notes.push(
      'processing.yaml: rejected cells are not applied (neural QC is not part of this app).',
    );
  if (strings(qc.annotation_fixes).length)
    notes.push('processing.yaml: annotation fixes are not applied.');
  const unused = Object.keys(limits).filter(
    (k) => !(k in PERCENT_LIMITS) && k !== 'max_speed_cm_s',
  );
  if (unused.length) notes.push(`processing.yaml: limits not used here: ${unused.join(', ')}.`);
  if (isObj(data.preprocess)) notes.push('processing.yaml: preprocess settings are this app’s.');
  return { record: parseRecord(qc), settings, notes };
}
