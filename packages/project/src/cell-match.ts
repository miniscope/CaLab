/**
 * Cell-match files (`identity/m-NNNN.json`, format `calab-cell-match`): pairs of cell ids that
 * name the same cell in two id spaces (`model.ts` `idSpaceOf`). The project file lists them in
 * `identity`.
 */
import type { CellMatchFile } from './generated/files';
import { FORMATS, IDENTITY_DIR, VERSIONS } from './formats.ts';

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
  const pairs = Array.from(seedIds)
    .filter((i) => final.has(i))
    .sort((a, b) => a - b)
    .map((i) => [i, i]);
  return {
    format: FORMATS['cell-match'],
    version: VERSIONS['cell-match'],
    id,
    method: 'seed',
    made_by: runId,
    a: sourceSpace,
    b: runSpace,
    pairs,
    scores: null,
  };
}
