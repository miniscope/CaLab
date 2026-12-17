/**
 * Single import point for the CaBaNA WASM module (crates/cabana/pkg/).
 *
 * Rule: no other file imports the wasm-pack output directly (an ESLint boundary enforces it).
 * `initCabanaWasm()` is lazy and idempotent.
 */
import init, {
  aurocAnalysisId,
  aurocCells,
  peth,
  pethAnalysisId,
  pethEpochEvents,
  pethEventPlan,
  pethLabelEvents,
  statesFromBouts,
  statesFromLabels,
  cameraToNeural,
  cleanBouts,
  cabanaVersion,
  placeAnalysisId,
  placeCells,
  positionQc,
  timingReport,
  cameraCoverage,
  clockProgress,
  annotationQc,
  frameAgreement,
  labelRegistry,
  markersOutside,
  preprocessBehavior,
  resolvePreprocessParams,
  rngVersion,
  PositionQc,
  PreprocessedBehavior,
} from '../../../../crates/cabana/pkg/calab_cabana.js';

export {
  aurocAnalysisId,
  aurocCells,
  peth,
  pethAnalysisId,
  pethEpochEvents,
  pethEventPlan,
  pethLabelEvents,
  statesFromBouts,
  statesFromLabels,
  cameraToNeural,
  cleanBouts,
  cabanaVersion,
  placeAnalysisId,
  placeCells,
  positionQc,
  timingReport,
  cameraCoverage,
  clockProgress,
  annotationQc,
  frameAgreement,
  labelRegistry,
  markersOutside,
  preprocessBehavior,
  resolvePreprocessParams,
  rngVersion,
  PositionQc,
  PreprocessedBehavior,
};

let ready: Promise<void> | null = null;

/**
 * Initialize the WASM module. In the browser, call it with no argument. Tests (Node has no
 * `fetch` for file URLs) pass the `.wasm` bytes.
 */
export function initCabanaWasm(wasmBytes?: BufferSource): Promise<void> {
  if (!ready) {
    ready = init(wasmBytes ? { module_or_path: wasmBytes } : undefined)
      .then(() => undefined)
      .catch((err) => {
        // Let a later call retry instead of staying stuck on a rejection.
        ready = null;
        throw err;
      });
  }
  return ready;
}
