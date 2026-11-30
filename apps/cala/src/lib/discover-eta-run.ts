/**
 * Discover's time left for the run on screen: the readings come from the run's history, the
 * prior from the cost curves finished runs left on this machine, and the shown value is held so
 * its words do not flip. The estimate itself is `discover-eta.ts`; this is display only.
 *
 * The remembered curves belong to one build of the app: stored under another build they are
 * dropped, so a release that changes what a frame costs starts from its own runs. A curve is
 * kept per field-of-view size (the cost of a frame grows with the pixels, so sizes do not mix).
 */
import {
  curveTopCells,
  discoverSecondsLeft,
  holdRough,
  learnCostCurve,
  type CostCurve,
  type EtaSample,
} from './discover-eta.ts';

/** The localStorage key of the remembered cost curves. */
export const ETA_STORAGE_KEY = 'cala.discover-eta.v1';

/** Readings taken from a run's history at most (its bins widen as the run grows). */
const MAX_READINGS = 240;

/** A fresh estimate is worked out once Discover has read this share of the recording more (and at least a second of it). */
const REFRESH_SHARE = 0.005;

/** A finished run's curve replaces the remembered one when it reaches at least this share of its cell count. */
const REPLACE_REACH = 0.9;

/** What the readings are read from (`StreamHistory.view`). */
export interface EtaHistory {
  view(
    key: string,
    t0: number,
    t1: number,
    maxBins: number,
  ): { t0: number; binS: number; n: number; mean: Float32Array; last: Float32Array } | null;
}

/**
 * The build the remembered curves belong to: the app version and commit, marked when the tree
 * had uncommitted changes. Null for a build that has neither a version nor a commit: nothing
 * tells such builds apart, so they remember nothing.
 */
export function etaBuild(
  version: string | undefined,
  commit: string,
  dirty: boolean,
): string | null {
  if (!version && !commit) return null;
  return `${version || 'dev'}@${commit}${dirty ? '+dirty' : ''}`;
}

/** This page's build (`etaBuild` of the build's constants). */
export function pageBuild(): string | null {
  return etaBuild(
    import.meta.env.VITE_APP_VERSION,
    typeof __CALA_COMMIT__ === 'string' ? __CALA_COMMIT__ : '',
    typeof __CALA_GIT_DIRTY__ === 'boolean' ? __CALA_GIT_DIRTY__ : false,
  );
}

/** The key of a field-of-view size. */
export const fovKey = (width: number, height: number): string => `${width}x${height}`;

function isCurve(v: unknown): v is CostCurve {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as { binCells?: unknown; ms?: unknown };
  return (
    typeof c.binCells === 'number' &&
    c.binCells > 0 &&
    Array.isArray(c.ms) &&
    c.ms.every((x) => x === null || (typeof x === 'number' && Number.isFinite(x) && x > 0))
  );
}

/** The curves stored under `build` (empty when none, unreadable, or stored by another build). */
function readCurves(build: string, storage?: Pick<Storage, 'getItem'>): Record<string, CostCurve> {
  const out: Record<string, CostCurve> = {};
  try {
    const raw = (storage ?? localStorage).getItem(ETA_STORAGE_KEY);
    const o: unknown = raw ? JSON.parse(raw) : null;
    if (typeof o !== 'object' || o === null) return out;
    const r = o as { build?: unknown; curves?: unknown };
    if (r.build !== build || typeof r.curves !== 'object' || r.curves === null) return out;
    for (const [k, v] of Object.entries(r.curves)) if (isCurve(v)) out[k] = v;
  } catch {
    // Unreadable or blocked storage: nothing remembered.
  }
  return out;
}

/** The cost curve remembered for this build and field-of-view size (null: none; always null without a build). */
export function loadCostCurve(
  build: string | null,
  fov: string,
  storage?: Pick<Storage, 'getItem'>,
): CostCurve | null {
  return build === null ? null : (readCurves(build, storage)[fov] ?? null);
}

/**
 * Remember a finished run's curve. It replaces the one kept for its field-of-view size unless it
 * reaches far fewer cells (`REPLACE_REACH`): a short run does not erase what a long one measured.
 * Curves of another build are dropped by the write. Silent when storage refuses.
 */
export function rememberCostCurve(
  build: string | null,
  fov: string,
  curve: CostCurve,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  if (build === null) return;
  const curves = readCurves(build, storage);
  const kept = curves[fov];
  if (kept && curveTopCells(curve) < REPLACE_REACH * curveTopCells(kept)) return;
  curves[fov] = curve;
  try {
    (storage ?? localStorage).setItem(ETA_STORAGE_KEY, JSON.stringify({ build, curves }));
  } catch {
    // Private window or blocked storage: the next run estimates from its own readings.
  }
}

/**
 * A run's readings from its history, oldest first: per bin of stream time the mean achieved
 * speed (`proc_fps`), the cell count (`cells`) and the pace (`target_fps`) at its end. A bin
 * with no speed is left out; a bin with no cell count or pace carries the one before it (no
 * cells before the first count; `target` before the first pace, and at the newest reading).
 */
export function etaSamples(
  history: EtaHistory,
  o: { fps: number; processed: number; target: number },
): EtaSample[] {
  if (!(o.fps > 0) || !(o.processed > 0)) return [];
  const t1 = o.processed / o.fps;
  const rate = history.view('proc_fps', 0, t1, MAX_READINGS);
  const cells = history.view('cells', 0, t1, MAX_READINGS);
  const pace = history.view('target_fps', 0, t1, MAX_READINGS);
  if (!rate) return [];
  let firstPace = o.target;
  if (pace)
    for (let j = 0; j < pace.n; j++)
      if (Number.isFinite(pace.last[j])) {
        firstPace = pace.last[j];
        break;
      }
  const out: EtaSample[] = [];
  let cellCount = 0;
  let target = firstPace;
  for (let j = 0; j < rate.n; j++) {
    if (cells && j < cells.n && Number.isFinite(cells.last[j])) cellCount = cells.last[j];
    if (pace && j < pace.n && Number.isFinite(pace.last[j])) target = pace.last[j];
    if (!(rate.mean[j] > 0)) continue;
    out.push({
      frame: Math.min(o.processed, Math.round((rate.t0 + (j + 1) * rate.binS) * o.fps)),
      cells: cellCount,
      fps: rate.mean[j],
      target,
    });
  }
  if (out.length > 0) out[out.length - 1].target = o.target;
  return out;
}

/** What `DiscoverEta.read` is given of the run now. */
export interface EtaRunState {
  history: EtaHistory;
  /** The recording's frame rate, Hz. */
  fps: number;
  /** Frames read, and the recording's frames. */
  processed: number;
  total: number;
  /** The pace in force, fps (0: Max). */
  target: number;
  /** The field-of-view size (`fovKey`). */
  fov: string;
}

/**
 * The time left a running Discover shows, in rounded seconds (`roundRough`; null: not enough of
 * the run yet). A fresh estimate is worked out as the run advances (`REFRESH_SHARE`), never on a
 * timer, and the shown value is held against flipping (`holdRough`). A new history (a new run)
 * starts over and looks up the prior of its field-of-view size.
 */
export class DiscoverEta {
  private history: EtaHistory | null = null;
  private prior: CostCurve | null = null;
  private shown: number | null = null;
  private at = -Infinity;

  constructor(
    private readonly build: string | null,
    private readonly storage?: Pick<Storage, 'getItem'>,
  ) {}

  read(o: EtaRunState): number | null {
    if (o.history !== this.history || o.processed < this.at) {
      this.history = o.history;
      this.prior = loadCostCurve(this.build, o.fov, this.storage);
      this.shown = null;
      this.at = -Infinity;
    }
    if (o.processed - this.at < Math.max(o.fps, REFRESH_SHARE * o.total)) return this.shown;
    this.at = o.processed;
    const sec = discoverSecondsLeft({
      samples: etaSamples(o.history, o),
      total: o.total,
      prior: this.prior,
    });
    this.shown = sec === null ? null : holdRough(this.shown, sec);
    return this.shown;
  }
}

/** Remember what a finished Discover run measured, for the next run of this build and field-of-view size. */
export function rememberRun(
  build: string | null,
  o: Omit<EtaRunState, 'total'>,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  if (build === null) return;
  const curve = learnCostCurve(etaSamples(o.history, o));
  if (curve) rememberCostCurve(build, o.fov, curve, storage);
}
