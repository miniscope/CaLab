/**
 * The wasm handles of resolved params in this thread: what the engine constructors take
 * (`new SlowLoop(.., params)`). Each worker gets the resolved JSON in its init message
 * (`run-params.ts`) and turns it into a handle here.
 */
import { ResolvedParams, resolveParams } from './cala-wasm.ts';
import { paramsContext, type ParamsLayer } from './run-params.ts';
import { errMsg } from './errors.ts';

let cached: { json: string; handle: ResolvedParams } | null = null;

/**
 * The handle of `json` (`ResolvedParams.toJson`'s text). Rebuilt only when the text changes
 * (a new run); the previous handle is freed then. Constructors only read it, so the handle is
 * never held past the next run's.
 */
export function paramsHandle(json: string): ResolvedParams {
  if (cached?.json !== json) {
    const handle = ResolvedParams.fromJson(json);
    cached?.handle.free();
    cached = { json, handle };
  }
  return cached.handle;
}

/** One refusal of a params resolve: the field's JSON pointer and why. */
export interface ParamsRefusal {
  pointer: string;
  message: string;
}

/**
 * A params resolve refused the layer. `refusals` holds each field's refusal as the engine gave
 * it; `message` gives them as sentences, each naming its pointer:
 * `The recording has no frame rate (...) (/time/fps_override).`
 */
export class ParamsRefusedError extends Error {
  readonly refusals: readonly ParamsRefusal[];
  constructor(refusals: readonly ParamsRefusal[], options?: ErrorOptions) {
    super(
      refusals
        .map((r) => {
          const m = r.message.replace(/[.\s]+$/, '');
          const where = r.pointer !== '' ? ` (${r.pointer})` : '';
          return `${m.charAt(0).toUpperCase()}${m.slice(1)}${where}.`;
        })
        .join(' '),
      options,
    );
    this.name = 'ParamsRefusedError';
    this.refusals = refusals;
  }
}

/** The refusals in the wasm's error text (`[{pointer, message}]` JSON); null when it is not that. */
function refusalsOf(text: string): ParamsRefusal[] | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(v) || v.length === 0) return null;
  const ok = v.every(
    (x) =>
      typeof x?.message === 'string' && (x.pointer === undefined || typeof x.pointer === 'string'),
  );
  return ok ? v.map((x) => ({ pointer: x.pointer ?? '', message: x.message })) : null;
}

/**
 * Resolve a run's params layer against its recording, once per run (the frame worker, at the
 * pipeline's start): the resolved JSON every other worker is sent. Throws `ParamsRefusedError`
 * when the engine refuses the layer.
 */
export function resolveRunParams(
  layer: ParamsLayer,
  info: { fps?: number | null; width: number; height: number },
): string {
  let r: ResolvedParams;
  try {
    r = resolveParams(JSON.stringify(layer), JSON.stringify(paramsContext(info)));
  } catch (e) {
    const refusals = refusalsOf(errMsg(e));
    throw refusals ? new ParamsRefusedError(refusals, { cause: e }) : e;
  }
  try {
    return r.toJson();
  } finally {
    r.free();
  }
}
