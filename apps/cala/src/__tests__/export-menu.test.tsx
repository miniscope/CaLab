// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ExportMenu } from '../components/ExportMenu.tsx';
import type { CellStore } from '../lib/cell-store.ts';
import type { Pass2Result, Pass2Store } from '../lib/pass2-store.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import type { StageLog } from '../lib/run-stages.ts';
import type { ExtractQcRun } from '../lib/qc-view.ts';
import type { HistoryUi } from '../components/HistoryPanel.tsx';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
});

/** The menu over one Extract result, with Extract's QC of it in `run`'s state. */
function mount(initial: ExtractQcRun['state'] | null, error?: string) {
  const result = { frames: 10, ids: new Uint32Array(2), version: 1 } as unknown as Pass2Result;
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
        liveResult={() => null}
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
