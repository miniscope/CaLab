// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ExportMenu } from '../components/ExportMenu.tsx';
import type { CellStore } from '../lib/cell-store.ts';
import type { Pass2Result, Pass2Store } from '../lib/pass2-store.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import type { StageLog } from '../lib/run-stages.ts';
import type { ExtractQcRun } from '../lib/qc-view.ts';
import type { HistoryUi } from '../components/HistoryPanel.tsx';
import { clearResultExported, resultExported } from '../lib/export-state.ts';
import { LIVE_TRACES_LEFT_OUT_NOTE, writeCalaExport, type ExportInput } from '../lib/export.ts';

// The archive itself is covered by export.test.ts; here only what the menu hands it matters.
vi.mock('../lib/export.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/export.ts')>()),
  calaExportBytes: () => 0,
  writeCalaExport: vi.fn(async () => {}),
}));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  clearResultExported();
  delete (globalThis as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  vi.clearAllMocks();
});

/**
 * The menu over one Extract result, with Extract's QC of it in `run`'s state. `live`: a stream's
 * menu, its Extract on factors and its live traces `liveResult`.
 */
function mount(
  initial: ExtractQcRun['state'] | null,
  error?: string,
  live?: { liveResult: Pass2Result },
) {
  const result = {
    frames: 10,
    ids: new Uint32Array(2),
    version: 1,
    ...(live ? { source: 'factors' } : {}),
  } as unknown as Pass2Result;
  const [run, setRun] = createSignal<ExtractQcRun | null>(
    initial === null ? null : { of: result, state: initial, ...(error ? { error } : {}) },
  );
  const pipeline = {
    record: () => ({ snapshot: () => ({}), flatFieldApplied: [] }),
    flatFieldMap: () => null,
  } as unknown as PipelineStore;
  const cells = {
    qc: () => null,
    qcBasis: () => 'provisional',
    firstSeen: () => undefined,
    status: () => null,
  } as unknown as CellStore;
  const ui = {
    run: { history: () => ({ toExport: () => ({}) }), events: () => ({ toJSON: () => '[]' }) },
  } as unknown as HistoryUi;
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <ExportMenu
        pipeline={pipeline}
        pass2={{ result: () => result } as unknown as Pass2Store}
        cells={cells}
        stages={{ runs: () => [] } as unknown as StageLog}
        ui={ui}
        live={live !== undefined}
        liveResult={() => live?.liveResult ?? null}
        label="rec"
        width={4}
        height={4}
        fps={20}
        extractQc={run}
      />
    ),
    host,
  );
  const npz = () => host.querySelector<HTMLButtonElement>('[data-testid="export-npz"]')!;
  const cadecon = () => host.querySelector<HTMLButtonElement>('[data-testid="export-cadecon"]')!;
  const testid = (id: string) => host.querySelector(`[data-testid="${id}"]`);
  return { result, setRun, npz, cadecon, testid };
}

describe("the export waits for Extract's QC", () => {
  it('holds both data exports while the QC is computing, and lets them go once it lands', () => {
    const m = mount('pending');
    expect(m.npz().disabled).toBe(true);
    expect(m.cadecon().disabled).toBe(true);
    expect(m.testid('export-qc-wait')).not.toBeNull();
    m.setRun({ of: m.result, state: 'landed' });
    expect(m.npz().disabled).toBe(false);
    expect(m.cadecon().disabled).toBe(false);
    expect(m.testid('export-qc-wait')).toBeNull();
    expect(m.testid('export-record-note')).not.toBeNull();
  });

  it('after a failure, exports with the provisional QC and says so', () => {
    const m = mount('failed', 'out of memory');
    expect(m.npz().disabled).toBe(false);
    const note = m.testid('export-qc-failed');
    expect(note?.textContent).toContain('provisional');
    expect(note?.getAttribute('title')).toContain('out of memory');
  });

  it('does not wait when no Extract QC was started for the result', () => {
    const m = mount(null);
    expect(m.npz().disabled).toBe(false);
    expect(m.testid('export-qc-wait')).toBeNull();
  });
});

/** A Save dialog: `cancel` dismisses it (an `AbortError`), otherwise the file takes the bytes. */
function stubSavePicker(cancel: boolean): void {
  (globalThis as { showSaveFilePicker?: unknown }).showSaveFilePicker = async () => {
    if (cancel) throw new DOMException('The user aborted a request.', 'AbortError');
    return {
      createWritable: async () => ({
        getWriter: () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
      }),
    };
  };
}

describe('the export and the leave warning', () => {
  it('a dismissed Save dialog leaves the result unexported and says nothing failed', async () => {
    stubSavePicker(true);
    const m = mount('landed');
    m.npz().click();
    await vi.waitFor(() => expect(m.npz().disabled).toBe(false));
    expect(resultExported()).toBe(false);
    expect(m.testid('export-error')).toBeNull();
  });

  it('a saved file marks the result exported', async () => {
    stubSavePicker(false);
    const m = mount('landed');
    m.npz().click();
    await vi.waitFor(() => expect(resultExported()).toBe(true));
    expect(writeCalaExport).toHaveBeenCalledTimes(1);
  });
});

describe("a stream's export with live traces for other cells", () => {
  it("leaves the live traces out and says so in the file's notes", async () => {
    stubSavePicker(false);
    const liveResult = {
      frames: 10,
      ids: Uint32Array.of(7, 8, 9),
      version: 1,
      traces: new Float32Array(30),
    } as unknown as Pass2Result;
    const m = mount('landed', undefined, { liveResult });
    m.npz().click();
    await vi.waitFor(() => expect(writeCalaExport).toHaveBeenCalledTimes(1));
    const input = vi.mocked(writeCalaExport).mock.calls[0][0] as ExportInput;
    expect(input.liveTraces).toBeUndefined();
    expect(input.notes).toContain(LIVE_TRACES_LEFT_OUT_NOTE);
  });
});
