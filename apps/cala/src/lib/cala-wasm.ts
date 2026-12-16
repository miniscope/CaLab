/**
 * Single import point for the cala WASM module (crates/cala/pkg/).
 *
 * Rule: no other file imports the wasm-pack output directly (an ESLint
 * boundary enforces it). `initCalaWasm()` is lazy and idempotent.
 *
 * Lives in the app rather than in `@calab/core`: only cala uses it, and
 * `@calab/core` must stay wasm-free (its barrel is imported by apps that never
 * load a WASM module).
 */
import { startMemoryReporter } from './memory-telemetry.ts';
import init, {
  ApplyLedger,
  AviHeader,
  aviIdx1PayloadLen,
  aviIsAvixContinuation,
  binFrames,
  binFrames16,
  cala_version,
  compressQuant,
  defaultParams,
  DiscoverSchedule,
  FactorExtractor,
  FactorWindow,
  FlatFieldEstimator,
  FovAccumulator,
  KeepRegion,
  MotionCorrector,
  Preprocessor,
  PreprocessWarmup,
  QcMonitor,
  ResolvedParams,
  resolveParams,
  scheduleConstants,
  SeedSource,
  SessionAligner,
  SettleCrop,
  quantizeTiles,
  tileLayout,
  factorHeader,
  SlowLoop,
  TileCompressor,
  WindowStats,
  GpuTileJob,
  cholInvUpperBatch,
  quantizeFrames,
  TraceEngine,
  TraceLibrary,
  TraceLibraryBuilder,
  VisitWorker,
} from '../../../../crates/cala/pkg/calab_cala.js';

export {
  ApplyLedger,
  AviHeader,
  aviIdx1PayloadLen,
  aviIsAvixContinuation,
  binFrames,
  binFrames16,
  cala_version,
  compressQuant,
  defaultParams,
  DiscoverSchedule,
  FactorExtractor,
  FactorWindow,
  FlatFieldEstimator,
  FovAccumulator,
  KeepRegion,
  MotionCorrector,
  Preprocessor,
  PreprocessWarmup,
  QcMonitor,
  ResolvedParams,
  resolveParams,
  scheduleConstants,
  SeedSource,
  SessionAligner,
  SettleCrop,
  quantizeTiles,
  tileLayout,
  factorHeader,
  SlowLoop,
  TileCompressor,
  WindowStats,
  GpuTileJob,
  cholInvUpperBatch,
  quantizeFrames,
  TraceEngine,
  TraceLibrary,
  TraceLibraryBuilder,
  VisitWorker,
};

let ready: Promise<void> | null = null;
let memory: WebAssembly.Memory | null = null;

/** Bytes of this thread's WASM heap (0 before `initCalaWasm`). */
export function calaWasmHeapBytes(): number {
  return memory?.buffer.byteLength ?? 0;
}

/**
 * Initialize the WASM module. In the browser, call it with no argument. Tests
 * (Node has no `fetch` for file URLs) pass the `.wasm` bytes.
 */
export function initCalaWasm(wasmBytes?: BufferSource): Promise<void> {
  if (!ready) {
    ready = init(wasmBytes ? { module_or_path: wasmBytes } : undefined)
      .then((wasm) => {
        memory = wasm.memory;
        // For memory measurements over DevTools/CDP: every thread that loads
        // the module (main or worker) reports its own linear memory size.
        (globalThis as { __calaWasmHeapBytes?: () => number }).__calaWasmHeapBytes =
          calaWasmHeapBytes;
        // Workers report their heap to the main thread's run telemetry
        // (lib/memory-telemetry.ts); the main thread counts its own directly.
        if (typeof window === 'undefined') startMemoryReporter(calaWasmHeapBytes);
      })
      .catch((err) => {
        // Let a later call retry instead of staying stuck on a rejection.
        ready = null;
        throw err;
      });
  }
  return ready;
}
