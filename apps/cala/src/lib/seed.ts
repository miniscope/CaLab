/**
 * Seeding and Apply on the main thread (docs/stages.md, "Seeded runs and Apply"): from a past
 * run's export (`cala-export.npz`, opened by `result-file.ts`), the footprints a new run starts
 * from (`SeedWire`, placed by the slow worker with the run's first batch), and what the run file
 * and the project record about it: the run's `links` entry (role `seed`, or `library` for Apply)
 * and, for a seeded run, the identity match file `identity/m-NNNN.json`.
 *
 * The engine side is `crates/cala/src/discover/seed.rs`: the cells are moved into the new run's
 * frame by the session aligner's transform (the past run's `fov_mean` against the mean of the new
 * run's first registered frames before the background floor) and rebuilt against the new run's calibration; their ids are kept, and new cells of a
 * seeded run get ids above the largest seed id. A merge keeps the lower id, so a seed id that is
 * still in the new run's export names the same cell: the match file pairs exactly those.
 */
import type { RunLink } from '@calab/project';
import type { LoadedResult } from './result-file.ts';
import type { SeedReport, SeedWire } from '../workers/slow-types.ts';

/** Which cells of the past run are taken (the params' `seed.select`). */
export type SeedSelect = 'all' | 'qc_pass' | 'ids';

/** Where a seed comes from: a run of the project (and its stream), or an export file. */
export interface SeedOrigin {
  /** The past run's id (`calab-run.json` `run.id`); null for a file outside the project. */
  run: string | null;
  /** The stream ref of the result, or null. */
  stream: string | null;
  /** The artifact read, relative to the run folder's stream folder (or the file's name). */
  artifact: string;
  /** The past run's cell id space (its results' `id_space`). */
  idSpace: string;
  /** The past run's config fingerprint, when known. */
  fingerprint: string | null;
  /** The past run's expected cell diameter, px (its derived value, else its resolved one). */
  sourceDiameterPx: number | null;
}

/** The ids `select` takes from `result` (in export order). */
export function selectSeedIds(
  result: Pick<LoadedResult, 'ids' | 'qc'>,
  select: SeedSelect,
  ids: readonly number[] = [],
): Uint32Array {
  if (select === 'all') return result.ids.slice();
  if (select === 'ids') {
    const want = new Set(ids);
    return result.ids.filter((id) => want.has(id));
  }
  const qc = result.qc;
  if (!qc) return new Uint32Array(0);
  return result.ids.filter((id) => qc.byId.get(id)?.pass === true);
}

/**
 * The seed of a run from an opened export: the cells `keep` (all when it lists every cell),
 * the export's `fov_mean` as the reference, crop origins from the export's run file `frame`
 * block (none: the full frame).
 */
export function seedWire(
  result: LoadedResult,
  keep: Uint32Array,
  apply: boolean,
  origin: [number, number] = [0, 0],
): SeedWire {
  const lib = result.library;
  const mean = result.images.find((i) => i.key === 'fov_mean');
  return {
    apply,
    width: result.width,
    height: result.height,
    ids: lib.ids.slice(),
    starts: lib.starts.slice(),
    pixels: lib.pixels.slice(),
    values: lib.values.slice(),
    centers: lib.centers.slice(),
    radii: lib.radii.slice(),
    ...(lib.skirt
      ? {
          skirt: {
            starts: lib.skirt.starts.slice(),
            blocks: lib.skirt.blocks.slice(),
            values: lib.skirt.values.slice(),
            blockPx: lib.skirt.blockPx,
          },
        }
      : {}),
    reference: mean ? mean.data.slice() : null,
    sourceOrigin: cropOrigin(result.meta),
    origin,
    keep: keep.length === lib.ids.length ? new Uint32Array(0) : keep.slice(),
  };
}

/** The crop origin `(y, x)` of an export's run (`meta_json.run.frame.crop_origin_yx`; none: 0, 0). */
export function cropOrigin(meta: Record<string, unknown>): [number, number] {
  const run = meta.run as { frame?: { crop_origin_yx?: unknown } } | undefined;
  const o = run?.frame?.crop_origin_yx;
  return Array.isArray(o) && o.length === 2 && o.every((v) => typeof v === 'number')
    ? [o[0] as number, o[1] as number]
    : [0, 0];
}

/** What an export says about where it came from (`meta_json.run`), for a link. */
export function seedOriginOf(
  result: LoadedResult,
  fallback: { run: string | null; stream: string | null; artifact: string },
): SeedOrigin {
  const run = result.meta.run as Record<string, unknown> | undefined;
  const header = run?.run as { id?: unknown } | undefined;
  const id = typeof header?.id === 'string' ? header.id : fallback.run;
  const results = Array.isArray(run?.results) ? (run!.results as Record<string, unknown>[]) : [];
  const mine =
    results.find((r) => r.stream === fallback.stream) ?? (results.length === 1 ? results[0] : null);
  const config = run?.config as { fingerprint?: unknown; resolved?: unknown } | undefined;
  const derived = run?.derived as Record<string, { value?: unknown }> | undefined;
  const resolved = config?.resolved as { scales?: { cell_diameter_px?: unknown } } | undefined;
  const d = derived?.['/scales/cell_diameter_px']?.value ?? resolved?.scales?.cell_diameter_px;
  return {
    run: id,
    stream: typeof mine?.stream === 'string' ? mine.stream : fallback.stream,
    artifact: fallback.artifact,
    idSpace: typeof mine?.id_space === 'string' ? mine.id_space : `cala:${id ?? fallback.artifact}`,
    fingerprint: typeof config?.fingerprint === 'string' ? config.fingerprint : null,
    sourceDiameterPx: typeof d === 'number' && d > 0 ? d : null,
  };
}

const unsigned = (v: number): number => (v === 0 ? 0 : v);

/**
 * How the tissue moved between the source and the new session, as the run page shows it: the
 * negated session transform (`SeedReport.transform` = `[rot_deg, dy, dx]`, the correction that
 * registers the new session onto the source). Tissue that moved down 7 and left 11 px reads
 * `shift 7, -11 px`; a rotation shows as the negated angle, only when it is not zero. The stored
 * values (the run file's `alignment`, the engine) are the transform itself.
 */
export function shiftLabel(transform: readonly [number, number, number]): string {
  const [rot, dy, dx] = transform;
  const turn = rot !== 0 ? ` · ${unsigned(-rot).toFixed(2)}°` : '';
  return `shift ${unsigned(-dy)}, ${unsigned(-dx)} px${turn}`;
}

/**
 * The run file's link for a seed or Apply run, once the slow worker placed the cells.
 * `alignment` is the session transform (`dy`, `dx` px, `rot_deg`) registering the new session onto
 * the source (`crates/cala/src/motion/session.rs`): a correction, not the tissue's movement.
 * Without rotation the cells move by `(-dy, -dx)`, so tissue that moved down 7 and left 11 px
 * is stored as `dy -7, dx 11`; the run page shows the movement (`shiftLabel`).
 */
export function seedLink(
  origin: SeedOrigin,
  select: SeedSelect,
  report: SeedReport,
): RunLink & Record<string, unknown> {
  const [rot, dy, dx] = report.transform;
  return {
    role: report.apply ? 'library' : 'seed',
    run: origin.run ?? origin.artifact,
    stream: origin.stream,
    artifact: origin.artifact,
    id_space: origin.idSpace,
    select,
    cells_offered: report.offered,
    cells_kept: report.kept,
    alignment: {
      dx,
      dy,
      rot_deg: rot,
      score: report.ncc,
      chance: report.chanceNcc,
      method: report.method === 'none' ? 'none' : `session-align:${report.method}`,
    },
    source_fingerprint: origin.fingerprint,
    source_scales: { cell_diameter_px: origin.sourceDiameterPx },
  };
}

/** A cell-match file (`identity/m-NNNN.json`, `calab-cell-match` version 1). */
export interface CellMatchFile {
  format: 'calab-cell-match';
  version: 1;
  id: string;
  method: 'seed' | 'registration';
  made_by: string;
  a: string;
  b: string;
  pairs: [number, number][];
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

/**
 * The lineage match of a seeded run: every seed id still in the run's final cells is the same
 * cell in both id spaces (merges keep the lower id; new cells get ids above the seeds).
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

/** What a run's params ask for (`seed`), when they ask for a seed. */
export interface SeedRequest {
  from: { run: string | null; stream: string | null; file: string | null };
  select: SeedSelect;
  ids: number[];
  apply: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** The `seed` block of merged params as a request (null: no seed asked for). */
export function seedRequest(params: Record<string, unknown>): SeedRequest | null {
  const seed = params.seed as Record<string, unknown> | undefined;
  const from = seed?.from as Record<string, unknown> | null | undefined;
  if (!seed || !from || typeof from !== 'object') return null;
  const f = { run: str(from.run), stream: str(from.stream), file: str(from.file) };
  if (!f.run && !f.file) return null;
  const select: SeedSelect =
    seed.select === 'qc_pass' || seed.select === 'ids' ? seed.select : 'all';
  const ids = Array.isArray(seed.ids)
    ? seed.ids.filter((x): x is number => Number.isInteger(x))
    : [];
  return { from: f, select, ids, apply: seed.apply === true };
}

/** A seed read and ready to send: its wire, where it came from, and what was asked. */
export interface PreparedSeed {
  wire: SeedWire;
  origin: SeedOrigin;
  request: SeedRequest;
}

/** Reads a seed's source and hands its wire to the slow worker (App wires both). */
export interface SeedProvider {
  /** Open the source export and select its cells; throws a readable message. */
  prepare(request: SeedRequest): Promise<PreparedSeed>;
  /** Send the wire to the slow worker for `session`'s run (before the run starts). */
  send(session: number, wire: SeedWire): void;
}

/** Read `request`'s source with `open` (the export of a project run or a picked file). */
export async function prepareSeed(
  request: SeedRequest,
  open: (from: SeedRequest['from']) => Promise<{ result: LoadedResult; artifact: string }>,
): Promise<PreparedSeed> {
  const { result, artifact } = await open(request.from);
  const keep = selectSeedIds(result, request.select, request.ids);
  if (keep.length === 0)
    throw new Error(
      request.select === 'qc_pass'
        ? 'No cell of that result passes QC; choose "All" to start from every cell.'
        : 'No cell of that result was chosen.',
    );
  return {
    wire: seedWire(result, keep, request.apply),
    origin: seedOriginOf(result, { run: request.from.run, stream: request.from.stream, artifact }),
    request,
  };
}

/** The link written before the run's first frame, before the cells are placed (no counts yet). */
export function plannedSeedLink(
  origin: SeedOrigin,
  request: SeedRequest,
  wire: SeedWire,
): RunLink & Record<string, unknown> {
  return {
    role: request.apply ? 'library' : 'seed',
    run: origin.run ?? origin.artifact,
    stream: origin.stream,
    artifact: origin.artifact,
    id_space: origin.idSpace,
    select: request.select,
    cells_offered: wire.keep.length > 0 ? wire.keep.length : wire.ids.length,
    cells_kept: null,
    alignment: null,
    source_fingerprint: origin.fingerprint,
    source_scales: { cell_diameter_px: origin.sourceDiameterPx },
  };
}

/** `1, 4, 7-9` as ids (ranges inclusive); junk is skipped. */
export function parseIds(text: string): number[] {
  const out = new Set<number>();
  for (const part of text.split(/[\s,]+/)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    for (let i = Math.min(a, b); i <= Math.max(a, b) && out.size < 100_000; i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}
