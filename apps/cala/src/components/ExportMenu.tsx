/**
 * The run's export, in the run rail's buttons' slot once there is a result: the .npz (with the
 * run record, the menu's first line) and the CaDecon file, streamed to disk with progress and
 * errors in one line beside the button.
 * While Extract's QC of the result is computing the data exports wait for it; after it fails
 * they write the provisional live QC and say so. The .npz names its QC basis (`qc_basis`).
 */
import { createResource, createSignal, Match, Show, Switch, type JSX } from 'solid-js';
import type { ByteSink } from '@calab/io';
import { Icon } from '@calab/ui';
import type { CellStore } from '../lib/cell-store.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import type { Pass2Result, Pass2Store } from '../lib/pass2-store.ts';
import type { RunFile } from '@calab/project';
import type { StageLog } from '../lib/run-stages.ts';
import { markResultExported, setExportInProgress } from '../lib/export-state.ts';
import { reportResultsExported } from '../lib/analytics-integration.ts';
import { fileFactorNotes } from '../lib/factor-run.ts';
import { errMsg } from '../lib/errors.ts';
import { runConfigText } from '../lib/config-file.ts';
import {
  cadeconCells,
  cadeconIsClassic,
  cadeconUsableCells,
  calaExportBytes,
  downloadBlob,
  DISCOVER_ONLY_EXPORT_NOTE,
  FACTORS_EXPORT_NOTE,
  EXPORT_FORMAT_VERSION,
  factorTailNote,
  fileStem,
  LIVE_TRACES_LEFT_OUT_NOTE,
  saveExport,
  writeCaDeconExport,
  writeCalaExport,
  type ExportInput,
} from '../lib/export.ts';
import { exportQcGate, type ExtractQcRun } from '../lib/qc-view.ts';
import type { HistoryUi } from './HistoryPanel.tsx';

export interface ExportMenuProps {
  pipeline: PipelineStore;
  pass2: Pass2Store;
  cells: CellStore;
  stages: StageLog;
  /** The run's history views (their bins and events go into the export). */
  ui: HistoryUi;
  /** A live source: the export takes the live traces (`liveResult`). */
  live?: boolean;
  /** A live run's traces once it has ended (null otherwise; always null for a recording). */
  liveResult: () => Pass2Result | null;
  /** Why a live run's traces could not be gathered (null: no error). */
  liveError?: () => string | null;
  /** A Discover-only run of a recording: the export takes Discover's traces (`liveResult`). */
  discoverOnly?: boolean;
  label: string;
  width: number;
  height: number;
  /** Frame rate, Hz (0 when unknown). */
  fps: number;
  /** Bits per pixel of the recording (the exported images' display ranges). */
  bitDepth?: number;
  /** The run file of the result being exported: its run's, as it is now (null: no run). */
  runFile?: () => RunFile | null;
  /** Extract's QC of the latest Extract result (null: none started); gates the data exports. */
  extractQc?: () => ExtractQcRun | null;
}

/** The export (see the module comment); renders nothing before there is a result. */
export function ExportMenu(props: ExportMenuProps): JSX.Element {
  const s = () => props.pipeline;
  const [passOnly, setPassOnly] = createSignal(true);
  const [exporting, setExporting] = createSignal<string | null>(null);
  const [exportError, setExportError] = createSignal<string | null>(null);
  const exportResult = () =>
    props.discoverOnly ? props.liveResult() : (props.pass2.result() ?? props.liveResult());
  const failure = () => exportError() ?? props.liveError?.() ?? null;
  const qcGate = () => exportQcGate(props.extractQc?.() ?? null, exportResult());
  const qcWait = () => qcGate().kind === 'wait';
  const qcFailure = () => {
    const g = qcGate();
    return g.kind === 'failed' ? g.error : null;
  };
  const blocked = () => !exportResult() || exporting() !== null || qcWait();

  /** Stream one export to disk (see `saveExport`), with progress and errors beside the button. */
  async function runExport(
    name: string,
    sizeHint: number,
    write: (sink: ByteSink, progress: (done: number, total: number) => void) => Promise<void>,
    formatVersion?: number,
  ): Promise<void> {
    setExportError(null);
    setExporting(`Exporting ${name}`);
    setExportInProgress(true);
    try {
      const saved = await saveExport(name, sizeHint, (sink) =>
        write(sink, (done, all) =>
          setExporting(`Exporting ${name}: ${all > 0 ? Math.floor((100 * done) / all) : 0}%`),
        ),
      );
      // A dismissed Save dialog wrote nothing: the result stays unexported (the leave warning holds).
      if (saved === 'cancelled') return;
      reportResultsExported(1, formatVersion);
      markResultExported();
    } catch (err) {
      setExportError(errMsg(err));
    } finally {
      setExporting(null);
      setExportInProgress(false);
    }
  }

  /**
   * A `?factors` stream: Extract's traces are the export's, with the live traces beside them
   * when they are for the same cells (otherwise a note says they are left out), the notes, and
   * the frames both cover.
   */
  const factorExport = (
    r: Pass2Result,
  ): Pick<ExportInput, 'liveTraces' | 'notes' | 'frameRange'> | null => {
    if (props.discoverOnly) return { notes: [DISCOVER_ONLY_EXPORT_NOTE] };
    if (!props.live) {
      // A recording's factor run (GPU or `?factors=file`): notes on what the settle and Extract read.
      const notes = fileFactorNotes(props.stages.runs());
      return notes.length ? { notes } : null;
    }
    if (r.source !== 'factors') return null;
    const live = props.liveResult();
    const same =
      live !== null &&
      live.ids.length === r.ids.length &&
      live.ids.every((id, i) => id === r.ids[i]);
    const tail = live !== null && r.frames < live.frames;
    return {
      ...(live && same ? { liveTraces: live.traces } : {}),
      notes: [
        FACTORS_EXPORT_NOTE,
        ...(live && !same ? [LIVE_TRACES_LEFT_OUT_NOTE] : []),
        ...(tail ? [factorTailNote(r.frames, live.frames)] : []),
      ],
      ...(tail ? { frameRange: { start: 0, end: r.frames } } : {}),
    };
  };
  /** `withRecord`: gather the run record (at write time only; the cell count in the button reads this reactively without it). */
  const exportInput = (withRecord = false): ExportInput | null => {
    const r = exportResult();
    if (!r) return null;
    const qc = props.cells.qc();
    const qcBasis = qc ? props.cells.qcBasis() : null;
    const runFile = withRecord ? props.runFile?.() : null;
    return {
      ...factorExport(r),
      label: props.label,
      width: props.width,
      height: props.height,
      fps: props.fps,
      result: r,
      run: s().record().snapshot(),
      keepCellsDropped: props.cells.status()?.keep?.cellsDropped ?? null,
      flatField: s().record().flatFieldApplied,
      flatFieldMap: s().flatFieldMap(),
      ...(props.bitDepth ? { bitDepth: props.bitDepth } : {}),
      stages: props.stages.runs(),
      qc,
      qcBasis,
      firstSeen: props.cells.firstSeen,
      history: {
        bins: props.ui.run.history().toExport(),
        eventsJson: props.ui.run.events().toJSON(),
      },
      // The run file is the run's as last written; its record says which QC this file holds.
      ...(runFile
        ? { runFile: { ...runFile, record: { ...runFile.record, qc_basis: qcBasis } } }
        : {}),
      version: import.meta.env.VITE_APP_VERSION || 'dev',
    };
  };
  /**
   * Of the kept cells, how many CaDecon can use: live traces have NaN gaps it skips cells for
   * (null until counted; for traces with no gaps, the kept cells).
   */
  const [usable] = createResource(
    () => {
      const r = exportResult();
      return r && r.signed === null ? { r, passOnly: passOnly(), qc: props.cells.qc() } : false;
    },
    async () => {
      const input = exportInput();
      return input ? cadeconUsableCells(input, passOnly()).catch(() => null) : null;
    },
  );
  const gaps = () =>
    exportResult()?.signed === null && usable.state === 'ready' ? usable() : null;
  const cadeconLabel = () => {
    if (!exportResult()) return '';
    const kept = keptForCaDecon();
    const n = gaps();
    return n != null && n < kept ? ` (${n} of ${kept} cells usable)` : ` (${kept} cells)`;
  };
  const keptForCaDecon = () => {
    const input = exportInput();
    return input ? cadeconCells(input, passOnly()).length : 0;
  };

  return (
    <Show when={exportResult() || exporting() || failure()}>
      <div class="cala-export" data-testid="run-export">
        <details class="cala-menu" data-testid="export-menu">
          <summary class="btn-primary btn-small" aria-disabled={!exportResult()}>
            Export &#9662;
          </summary>
          <div class="cala-menu__body">
            <span class="cala-menu__note" data-testid="export-record-note">
              Includes the run record
            </span>
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="export-npz"
              disabled={blocked()}
              title={
                props.live || props.discoverOnly
                  ? 'Footprints, the live traces, motion, flicker, cell metadata and the run file (NumPy .npz).'
                  : "Footprints, Extract's traces, motion, flicker, the stages run, cell metadata and the run file (NumPy .npz)."
              }
              onClick={() => {
                const input = exportInput(true);
                if (input)
                  void runExport(
                    `${fileStem(props.label)}_cala.npz`,
                    calaExportBytes(input),
                    (sink, prog) => writeCalaExport(input, sink, { onProgress: prog }),
                    EXPORT_FORMAT_VERSION,
                  );
              }}
            >
              Export (.npz)
            </button>
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="export-cadecon"
              disabled={blocked()}
              title={`Traces for CaDecon (open the file there, sampling rate ${props.fps > 0 ? `${props.fps} Hz` : 'of your recording'}).${
                exportResult()?.signed === null
                  ? ' These are live traces (non-negative, no zero-baseline signed ones). CaDecon skips every cell with a gap in them, such as the frames before the cell was found; run Extract for complete traces.'
                  : ''
              }`}
              onClick={() => {
                const input = exportInput(true);
                if (input)
                  void runExport(
                    `${fileStem(props.label)}_cala_cadecon.npz`,
                    input.result.frames * cadeconCells(input, passOnly()).length * 4,
                    (sink, prog) =>
                      writeCaDeconExport(input, sink, passOnly(), { onProgress: prog }),
                  );
              }}
            >
              Export for CaDecon{cadeconLabel()}
            </button>
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="export-config"
              disabled={!props.runFile?.()}
              title="The settings this run asked for, as a config file (Load config takes it, or this run's .npz, in another recording)."
              onClick={() => {
                const run = props.runFile?.();
                const text = run ? runConfigText(run, `Settings of run ${run.run.id}`) : null;
                if (!text) return;
                downloadBlob(
                  `${fileStem(props.label)}_cala-config.json`,
                  new Blob([text], { type: 'application/json' }),
                );
              }}
            >
              Config (.json)
            </button>
            <label class="cala-check">
              <input
                type="checkbox"
                checked={passOnly()}
                onChange={(e) => setPassOnly(e.currentTarget.checked)}
              />
              QC-passing cells only (CaDecon)
            </label>
            <Show
              when={
                exportResult() &&
                !cadeconIsClassic(
                  exportResult()!.frames,
                  cadeconCells(exportInput()!, passOnly()).length,
                )
              }
            >
              <span class="cala-readout cala-wrap" data-testid="cadecon-large-note">
                Too large for CaDecon to open (over 512 MB of traces): use the .npz with np.load, or
                export fewer cells.
              </span>
            </Show>
          </div>
        </details>
        {/* Progress, the QC wait and failures: one line, cut with an ellipsis (the title has it all). */}
        <span class="cala-export__note">
          <Show
            when={exporting()}
            fallback={
              <Show
                when={failure()}
                fallback={
                  <Switch>
                    <Match when={qcWait()}>
                      <span
                        class="cala-num"
                        data-testid="export-qc-wait"
                        title="Export waits for Extract's QC of the whole recording, so the file holds the final verdicts."
                      >
                        QC finishing…
                      </span>
                    </Match>
                    <Match when={qcFailure()}>
                      <span
                        class="cala-status"
                        data-testid="export-qc-failed"
                        data-state="warning"
                        title={`Extract's QC failed (${qcFailure()}): exports carry the provisional live QC.`}
                      >
                        <Icon name="warning" size={12} /> Extract's QC failed: exports carry the
                        provisional live QC
                      </span>
                    </Match>
                  </Switch>
                }
              >
                <span
                  class="cala-status"
                  data-testid="export-error"
                  data-state="error"
                  title={`Export failed: ${failure()}`}
                >
                  Export failed: {failure()}
                </span>
              </Show>
            }
          >
            <span class="cala-num" data-testid="export-progress" title={exporting() ?? undefined}>
              {exporting()}
            </span>
          </Show>
        </span>
      </div>
    </Show>
  );
}
