/**
 * Cell-match files (`identity/m-NNNN.json`, format `calab-cell-match`): pairs of cell ids that
 * name the same cell in two id spaces (`model.ts` `idSpaceOf`). The project file lists them in
 * `identity`.
 */
import { IDENTITY_DIR } from './formats.ts';

/** A cell-match file. */
export interface CellMatchFile {
  format: 'calab-cell-match';
  version: 1;
  /** `m-NNNN`, the file's name without `.json`. */
  id: string;
  /** `seed`: the lineage of a seeded run; `registration`: matched by footprint registration. */
  method: 'seed' | 'registration';
  /** The run that made the match. */
  made_by: string;
  /** The two id spaces; each pair is `[id in a, id in b]`. */
  a: string;
  b: string;
  pairs: [number, number][];
  /** One score per pair, or null when the method has none. */
  scores: number[] | null;
}

/** The next unused match id among the project's identity files (`identity/m-0001.json` ..). */
export function nextMatchId(identity: readonly string[]): string {
  let max = 0;
  for (const p of identity) {
    const m = /m-(\d+)\.json$/.exec(p);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `m-${String(max + 1).padStart(4, '0')}`;
}

/** The path of match `id` relative to the project folder. */
export function matchPath(id: string): string {
  return `${IDENTITY_DIR}/${id}.json`;
}

/**
 * The lineage match of a seeded run: every seed id still among the run's final cells is the same
 * cell in both id spaces (the seeding app keeps a seed's id through merges and gives new cells
 * ids above the seeds).
 */
export function seedMatch(
  id: string,
  runId: string,
  sourceSpace: string,
  runSpace: string,
  seedIds: ArrayLike<number>,
  finalIds: ArrayLike<number>,
): CellMatchFile {
  const final = new Set(Array.from(finalIds));
  const pairs: [number, number][] = Array.from(seedIds)
    .filter((i) => final.has(i))
    .sort((a, b) => a - b)
    .map((i) => [i, i]);
  return {
    format: 'calab-cell-match',
    version: 1,
    id,
    method: 'seed',
    made_by: runId,
    a: sourceSpace,
    b: runSpace,
    pairs,
    scores: null,
  };
}
