import { describe, it, expect, afterEach, beforeEach, onTestFinished, vi } from 'vitest';
import { render } from 'solid-js/web';
import { LEAVE_MESSAGE, atRisk } from '@calab/ui';
import type { FrameSourceInfo } from '../lib/frame-source.ts';
import type { FrameClient } from '../lib/frame-client.ts';
import type { PipelineStepResult } from '../lib/pipeline-types.ts';
import type { PipelinePlan } from '../lib/pipeline-plan.ts';
import { makeFile } from './synth-avi.ts';
import { MemDir } from './mem-dir.ts';
import { fileText } from '@calab/project';
import { calaRunFile } from '../lib/run-file.ts';

// uPlot needs a real browser (matchMedia); the shared barrels pull it in but
// this app draws no charts.
vi.mock('uplot', () => ({ default: class {} }));
vi.mock('@dschz/solid-uplot', () => ({ SolidUplot: () => null }));

// jsdom has no Worker; the real client is covered by the frame-source tests
// (the source itself) and the Playwright smoke test (worker + wasm).
const INFO: FrameSourceInfo = {
  frameCount: 50,
  width: 4,
  height: 3,
  bitDepth: 8,
  fourcc: 'GREY',
  bottomUp: true,
  fps: 20,
  fpsSource: 'timestamps',
  fpsFromMetadata: 20,
  fpsFromTimestamps: 20,
  aviDeclaredFps: 60,
  timestampCount: 50,
  frameTimesMs: null,
  files: [
    { name: '0.avi', frames: 30 },
    { name: '1.avi', frames: 20 },
  ],
  ignoredFiles: [],
  warnings: ['A test warning.'],
};

const fake = vi.hoisted(() => ({
  open: vi.fn(),
  readFrame: vi.fn(),
  readFrames: vi.fn(),
  dispose: vi.fn(),
  startPipeline: vi.fn(),
  stepPipeline: vi.fn(),
  stopPipeline: vi.fn(),
  probe: vi.fn(),
  openSessions: vi.fn(),
}));
vi.mock('../lib/frame-client.ts', () => ({ createFrameClient: (): FrameClient => fake }));
// No slow worker in jsdom; discovery itself is tested in cells.test.ts.
vi.mock('../lib/slow-client.ts', () => ({
  createSlowClient: () => ({
    visitWorkers: 0,
    release() {},
    ready: () => Promise.resolve(),
    dispose() {},
  }),
  RESERVED_THREADS: 5,
  PARALLEL_FORWARD_BUFFERS: 4,
  visitWorkerCount: () => 0,
}));

// The compress worker exists on every page but `?factors=0` (a stream's factor default); none in jsdom.
vi.mock('../lib/compress-client.ts', () => ({
  createCompressClient: () => ({
    backfill() {},
    extract() {},
    extractCancel() {},
    releaseHelpers() {},
    helpersReady() {},
    dispose() {},
  }),
}));

// Look-back is on by default for recordings but needs worker threads, which jsdom has not; a test
// that checks the run's params as shipped lifts the block (`lookback.blocked = null`).
const lookback = vi.hoisted(() => ({ blocked: 'No look-back worker in jsdom.' as string | null }));
vi.mock('../lib/lookback-client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/lookback-client.ts')>()),
  createLookbackClient: () => ({
    blocked: () => lookback.blocked,
    begin: () => lookback.blocked === null,
    params() {},
    cap() {},
    rows() {},
    flatField() {},
    backState() {},
    reset() {},
    poolSize: 0,
  }),
}));

import App from '../App.tsx';
import { resolveRunParams } from '../lib/params-handle.ts';
import { runParams, type ParamsLayer } from '../lib/run-params.ts';
import { initTestWasm } from './wasm-test.ts';
import { DEFAULT_PARAMS, recordingGolden } from './params-fixtures.ts';
import { ProjectWriter } from '../lib/project-store.ts';

HTMLCanvasElement.prototype.getContext = (() =>
  null) as typeof HTMLCanvasElement.prototype.getContext;

const PLAN: PipelinePlan = {
  frameCount: 50,
  batchSize: 8,
  calibrationFrames: 50,
  motionWarmupFrames: 50,
  previewMaxSide: 320,
  boundaries: [],
  sessionFix: true,
  params: DEFAULT_PARAMS,
};

const image = () => ({ width: 4, height: 3, data: new Float32Array(12) });

/** A pipeline that runs one setup step, then batches of 25 frames, then is done. */
function fakePipeline(): void {
  let next = 0;
  fake.startPipeline.mockImplementation(async () => {
    next = 0;
    return PLAN;
  });
  fake.stopPipeline.mockResolvedValue(undefined);
  // Opening probes each session of the project (one for a recording folder).
  fake.probe.mockImplementation(async (sessions: unknown[]) =>
    sessions.map(() => ({ info: INFO })),
  );
  fake.stepPipeline.mockImplementation(async (): Promise<PipelineStepResult> => {
    const timings = { readMs: 1, preprocessMs: 2, motionMs: 3, otherMs: 0, traceMs: 0 };
    if (next === 0) {
      next = 1;
      return { kind: 'setup', phase: 'calibrate', done: 50, total: 50, timings };
    }
    if (next > 50) return { kind: 'done' };
    const start = next - 1;
    next += 25;
    return {
      kind: 'batch',
      start,
      count: 25,
      dy: new Float32Array(25).fill(0.5),
      dx: new Float32Array(25).fill(-1),
      quality: new Float32Array(25),
      flags: new Uint32Array(25),
      flickerOffset: new Float32Array(25),
      flickerGain: new Float32Array(25).fill(0.01),
      previews: {
        frame: start + 24,
        raw: image(),
        preprocessed: image(),
        corrected: image(),
        output: image(),
      },
      timings,
    };
  });
}

let dispose: (() => void) | undefined;
beforeEach(fakePipeline);
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  vi.clearAllMocks();
});

/** Click a tab of the right-hand column (a diagnostics tab through the More menu). */
function openTab(root: HTMLElement, id: string): void {
  const sel = `[data-testid="tab-${id}"]`;
  if (!root.querySelector(sel))
    root.querySelector<HTMLButtonElement>('[data-testid="tab-more"]')!.click();
  root.querySelector<HTMLButtonElement>(sel)!.click();
}

function mount(): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(() => <App />, root);
  return root;
}

/** Pick a folder: its setup page shows (sessions, settings, Run); nothing is opened yet. */
async function pickSetup(root: HTMLElement, files: File[]): Promise<void> {
  const input = root.querySelector<HTMLInputElement>('[data-testid="folder-input"]')!;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(root.querySelector('[data-testid="run-start"]')).not.toBeNull());
}

/** Press Run on the setup page: the run page opens its recording and runs. */
function run(root: HTMLElement): void {
  root.querySelector<HTMLButtonElement>('[data-testid="run-start"]')!.click();
}

/** Pick a one-recording folder and press Run on its setup page. */
async function pick(root: HTMLElement, files: File[]): Promise<void> {
  await pickSetup(root, files);
  run(root);
  await vi.waitFor(() => expect(fake.open).toHaveBeenCalled());
}

/** "Open another folder" in the header. */
/** Answer `window.confirm` with `yes` for the rest of the test. */
function answerConfirm(yes: boolean): void {
  const spy = vi.spyOn(window, 'confirm').mockReturnValue(yes);
  onTestFinished(() => spy.mockRestore());
}

/** Leave the run page, saying yes if it asks first (a run going or an unsaved result). */
function leave(root: HTMLElement): void {
  answerConfirm(true);
  [...root.querySelectorAll<HTMLButtonElement>('.compact-header__actions button')]
    .find((b) => b.textContent?.startsWith('Open another'))!
    .click();
}

describe('App', () => {
  it('opens on the folder picker with a directory input', () => {
    const root = mount();
    expect(root.querySelector('.app-header__title')?.textContent).toBe('Cala');
    // Nothing loaded, nothing running: leaving asks nothing.
    expect(atRisk()).toBe(false);
    expect(root.querySelector('.drop-zone')).not.toBeNull();
    const folder = root.querySelector('[data-testid="folder-input"]')!;
    expect(folder.hasAttribute('webkitdirectory')).toBe(true);
    expect(folder.hasAttribute('multiple')).toBe(true);
    expect(root.querySelector('.dashboard-shell')).toBeNull();
  });

  it('opens a folder and shows the viewer, scrubber and info panel', async () => {
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    const files = [
      makeFile('0.avi', new Uint8Array(4), 'rec'),
      makeFile('1.avi', new Uint8Array(4), 'rec'),
    ];
    await pick(root, files);

    await vi.waitFor(() => expect(root.querySelector('.dashboard-shell')).not.toBeNull());
    expect(fake.open).toHaveBeenCalledWith(
      files.map((file) => ({ file, relPath: `rec/${file.name}` })),
    );
    expect(root.querySelector('.compact-header__file')?.textContent).toBe('rec');
    expect(root.querySelector('.compact-header__info')?.textContent).toContain('50 frames');

    const slider = root.querySelector<HTMLInputElement>('input[type="range"][aria-label="Frame"]')!;
    expect(slider.max).toBe('49');
    expect(root.querySelector('[data-testid="frame-canvas"]')).not.toBeNull();
    await vi.waitFor(() => expect(fake.readFrame).toHaveBeenCalledWith(0));
    expect(root.querySelector('[data-testid="frame-readout"]')?.textContent).toContain('1 / 50');

    openTab(root, 'settings');
    const info = root.querySelector('[data-panel-id="info"]')!.textContent!;
    expect(info).toContain('4 × 3 px, 8-bit (GREY)');
    expect(info).toContain('20.00 Hz from timeStamps.csv');
    expect(info).toContain('60.0 Hz (declared by the writer, ignored)');
    expect(info).toContain('0.avi');
    expect(info).toContain('A test warning.');

    // Scrubbing requests that frame and updates the readout.
    slider.value = '25';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(fake.readFrame).toHaveBeenCalledWith(25));
    expect(root.querySelector('[data-testid="frame-readout"]')?.textContent).toContain('26 / 50');
  });

  it('previews live defaults before connecting and keeps explicit levels', async () => {
    const root = mount();
    const url = root.querySelector<HTMLInputElement>('[data-testid="live-url"]')!;
    url.value = 'ws://127.0.0.1:9';
    url.dispatchEvent(new Event('input', { bubbles: true }));
    root.querySelector<HTMLButtonElement>('[data-testid="live-connect"]')!.click();
    const choice = () =>
      root.querySelector('[data-testid="lookback-level"] [aria-checked="true"]')?.textContent;
    await vi.waitFor(() => expect(choice()).toBe('Standard'));
    expect(root.querySelector('[data-testid="run-mode"]')?.textContent).toBe('Live stream');
    expect(root.querySelector('[data-testid="extract-after-discover"]')).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-testid="lookback-level-off"]')!.click();
    expect(choice()).toBe('Off');
    expect(root.querySelector('[data-testid="run-fact-stages"]')?.textContent).toContain(
      'Final settle',
    );
    expect(fake.startPipeline).not.toHaveBeenCalled();
  });

  it('shows the settings on the setup page, runs on Run, and shows progress and the history', async () => {
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pickSetup(root, [makeFile('0.avi', new Uint8Array(4))]);
    // The setup page: the one session, the settings with their hidden slots, and Run. Nothing
    // is opened or started before Run.
    expect(root.querySelector('[data-testid="setup-settings"]')).not.toBeNull();
    expect(root.querySelectorAll('[data-testid="project-row"]')).toHaveLength(1);
    expect(root.querySelector('[data-testid="plan-start"]')).toBeNull();
    expect(root.querySelector('.dashboard-shell')).toBeNull();
    expect(fake.open).not.toHaveBeenCalled();
    expect(fake.startPipeline).not.toHaveBeenCalled();
    // The settings come from the params schema: the main fields, and Advanced folded.
    const main = root.querySelector('[data-testid="params-main"]');
    expect(main?.querySelector('[data-testid="cell-body-diameter"]')).not.toBeNull();
    expect(main?.querySelector('[data-testid="footprint-spread"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="footprint-readout"]')?.textContent).toMatch(
      /Footprint ≈ 10 px \(16 µm\) at 1\.60 µm per pixel, assuming a Miniscope V4/,
    );
    expect(root.querySelector('[data-testid="scope-assumed-note"]')?.textContent).toBe(
      'Microscope not identified — assuming Miniscope V4. Change it if this is wrong.',
    );
    expect(root.querySelector('[data-testid="scope-preset"]')).not.toBeNull();
    // The card leads with the footprint as a chain: microscope × cell × spread → footprint.
    const chain = () => root.querySelector('[data-testid="footprint-chain"]')?.textContent ?? '';
    expect(chain()).toMatch(/Miniscope V4.*1\.60 µm\/px.*cell 10 µm.*spread 1\.6.*footprint 10 px/);
    expect(root.querySelector('[data-testid="footprint-gauge"]')?.getAttribute('data-source')).toBe(
      'assumed',
    );
    // Picking a preset shows its optics read-only until Edit optics.
    const pick = root.querySelector<HTMLSelectElement>('[data-testid="scope-preset"]')!;
    pick.value = 'miniscope-v4';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
    const pixel = () =>
      root.querySelector<HTMLInputElement>('[data-pointer="/optics/sensor_pixel_um"] input')!;
    expect(pixel().value).toBe('4.8');
    expect(pixel().disabled).toBe(true);
    // A locked row has no reset, so the preset's value cannot be cleared from it.
    expect(
      root
        .querySelector('[data-pointer="/optics/sensor_pixel_um"]')
        ?.classList.contains('param-form__field--off'),
    ).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-testid="scope-optics-edit"]')!.click();
    expect(pixel().disabled).toBe(false);
    pick.value = '';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
    // Spatial binning is a processing choice under Advanced, not a microscope value; on, the
    // chain shows the footprint after it.
    const binning = root.querySelector<HTMLInputElement>('[data-testid="spatial-binning"]')!;
    expect(binning.closest('[data-testid="params-advanced"]')).not.toBeNull();
    expect(binning.closest('.cala-optics')).toBeNull();
    binning.click();
    expect(chain()).toMatch(/footprint 10 px.*5 px after 2 × 2/);
    binning.click();
    expect(chain()).not.toContain('after 2 × 2');
    // Look-back is a level picker: Off (a recording's default), Light, Standard and Thorough.
    const lookback = main?.querySelector('[data-testid="lookback-level"]');
    expect(
      Array.from(lookback?.querySelectorAll('[role="radio"]') ?? []).map((b) => b.textContent),
    ).toEqual(['Off', 'Light', 'Standard', 'Thorough']);
    expect(lookback?.querySelector('[aria-checked="true"]')?.textContent).toBe('Off');
    expect(main?.querySelector('[data-testid="lookback-level-help"]')?.textContent).toMatch(
      /Default for recordings/,
    );
    (main?.querySelector('[data-testid="lookback-level-thorough"]') as HTMLElement).click();
    expect(lookback?.querySelector('[aria-checked="true"]')?.textContent).toBe('Thorough');
    expect(main?.querySelector('[data-testid="lookback-level-help"]')?.textContent).toMatch(
      /^Twice Standard's re-reading/,
    );
    expect(main?.querySelector('[data-testid="extract-after-discover"]')).not.toBeNull();
    expect(main?.querySelector('[data-testid="cell-diameter-px"]')).toBeNull();
    expect(
      root.querySelector('[data-testid="params-advanced"] [data-testid="cell-diameter-px"]'),
    ).not.toBeNull();
    // Starting footprints belong to Discover. The automatic crop has no settings.
    expect(root.querySelector<HTMLElement>('[data-testid="prerun-slot-seed"]')?.hidden).toBe(false);
    expect(root.querySelector('[data-testid="seed-picker"]')).not.toBeNull();
    // The picker sits in a settings card (Stages: it sets the cells Discover starts with), not
    // loose below them.
    expect(
      root.querySelector('[data-testid="prerun-slot-seed"]')?.closest('.settings-section'),
    ).not.toBeNull();
    // Without folder access past runs are in downloaded zips: the picker says why none is listed.
    expect(root.querySelector('[data-testid="seed-unlisted"]')?.textContent).toContain('zip');
    // A phone-width scroll cue sits with the sessions table (CSS shows it only where it is cut).
    expect(root.querySelector('[data-testid="project-scroll-hint"]')?.textContent).toContain(
      'sideways',
    );
    expect(root.querySelector('[data-testid="prerun-slot-crop"]')).toBeNull();
    expect(root.querySelector('[data-testid="source-mode"]')?.textContent).toBe('Recording');
    expect(
      root.querySelector('[data-testid="params-settle"] [data-testid="final-settle-level"]'),
    ).not.toBeNull();
    expect(root.querySelectorAll('.cala-setup-step')).toHaveLength(3);
    expect(root.querySelectorAll('.cala-flow-arrow')).toHaveLength(2);
    expect(root.querySelector('[data-testid="work-per-frame"]')).toBeNull();
    expect(
      root.querySelector('[data-testid="params-advanced"] [data-testid="setup-speed"]'),
    ).not.toBeNull();
    // Repeatable sits under Speed, off by default (the schema's default), with its note.
    const repeatable = root.querySelector<HTMLInputElement>('[data-testid="repeatable-toggle"]');
    expect(repeatable?.checked).toBe(false);
    expect(root.querySelector('[data-testid="repeatable-note"]')?.textContent).toContain(
      'No effect at Max',
    );
    // Run opens the run page, which starts at once.
    run(root);
    await vi.waitFor(() => expect(fake.startPipeline).toHaveBeenCalledTimes(1));
    expect(root.querySelector('[data-testid="setup-settings"]')).toBeNull();
    const status = () => root.querySelector('[data-testid="pipeline-status"]')?.textContent;
    await vi.waitFor(() => expect(status()).toMatch(/^(Discover done|Done)$/));
    expect(root.querySelector('[data-testid="pipeline-readout"]')?.textContent).toContain(
      'frame 50 / 50',
    );
    // The Run panel's convergence plot (in every layout) and the History tab (one group shown) are up.
    expect(root.querySelector('[data-testid="history-convergence"]')).not.toBeNull();
    // Batch timings (3 ms of motion per 25 frames, twice) are averaged per frame.
    openTab(root, 'compute');
    const fold = root.querySelector<HTMLDetailsElement>('[data-testid="compute-timing"]')!;
    fold.open = true;
    fold.dispatchEvent(new Event('toggle'));
    const motion = root.querySelector(
      '[data-testid="pipeline-stages"] [data-testid="timing-stage-motion"]',
    );
    expect(motion?.textContent).toBe('motion0.12');
    openTab(root, 'history');
    expect(root.querySelector('[data-testid="history-tab"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="history-imaging"]')).not.toBeNull();
    expect(root.querySelectorAll('[data-testid="cells-view"]')).toHaveLength(1);

    // The settings used are a read-only line; Discover is one line in its hue with ✓.
    expect(root.querySelector('[data-testid="settings-summary"]')).not.toBeNull();
    expect(
      root.querySelector('[data-testid="settings-used"] [data-testid="params-main"]'),
    ).toBeNull();
    expect(root.querySelector('[data-testid="change-settings"]')).not.toBeNull();
    const discover = root.querySelector('[data-testid="step-panel-discover"]')!;
    expect(discover.getAttribute('data-state')).toBe('done');
    expect(discover.textContent).toMatch(/^Discover0 cells/);
    // The status line is for assistive tech only (the rail says it); Extract's status sits on
    // Extract's block, and the Final settle has no stop button in the tab (the rail has it).
    expect(
      root
        .querySelector('[data-testid="pipeline-status"]')
        ?.classList.contains('cala-visually-hidden'),
    ).toBe(true);
    expect(
      root.querySelector('[data-testid="run-results"] [data-testid="pass2-status"]'),
    ).not.toBeNull();
    expect(root.querySelector('[data-testid="lookback-stop-settling"]')).toBeNull();

    // Opening another folder stops the worker-side pipeline.
    leave(root);
    expect(fake.stopPipeline).toHaveBeenCalled();
    // The next recording opens on its own setup page; its run shows nothing of the last run.
    await pickSetup(root, [makeFile('0.avi', new Uint8Array(4))]);
    expect(fake.startPipeline).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[data-testid="run-export"]')).toBeNull();
    expect(root.querySelector('[data-testid="pipeline-status"]')).toBeNull();
  });

  it('Change settings and run again returns to the setup page with the settings kept', async () => {
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pickSetup(root, [makeFile('0.avi', new Uint8Array(4))]);
    const px = root.querySelector<HTMLInputElement>('[data-testid="cell-diameter-px"]')!;
    px.value = '12';
    px.dispatchEvent(new Event('change', { bubbles: true }));
    run(root);
    const status = () => root.querySelector('[data-testid="pipeline-status"]')?.textContent;
    await vi.waitFor(() => expect(status()).toMatch(/^(Discover done|Done)$/));
    // The run page names what was asked for and where it came from.
    const row = root.querySelector(
      '[data-testid="settings-used-row"][data-ptr="/scales/cell_diameter_px"]',
    );
    expect(row?.textContent).toContain('12');
    expect(row?.textContent).toContain('Set on the setup page');
    answerConfirm(true);
    root.querySelector<HTMLButtonElement>('[data-testid="change-settings"]')!.click();
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="setup-settings"]')).not.toBeNull(),
    );
    // The setup page has nothing at stake: Back to CaLab and closing the tab ask nothing.
    expect(atRisk()).toBe(false);
    expect(root.querySelector<HTMLInputElement>('[data-testid="cell-diameter-px"]')!.value).toBe(
      '12',
    );
    // Run again: a second run with the same settings.
    run(root);
    await vi.waitFor(() => expect(fake.startPipeline).toHaveBeenCalledTimes(2));
  });

  it('puts the run rail over one row of tabs, keyboard-operable and remembered', async () => {
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pick(root, [makeFile('0.avi', new Uint8Array(4))]);
    const stage = () => root.querySelector('[data-testid="run-strip-stage"]')?.textContent;
    await vi.waitFor(() => expect(stage()).toBe('Discover done'));
    // The rail: the stage track with Discover done, and Cells at 0 on this cell-less recording.
    expect(
      root.querySelector('[data-testid="run-step-discover"]')?.getAttribute('data-state'),
    ).toBe('done');
    expect(root.querySelector('[data-testid="cells-readout"]')?.textContent).toBe('0');
    expect(root.querySelector('[data-testid="pipeline-readout"]')?.textContent).toMatch(
      /^frame 50 \/ 50 · /,
    );
    // One tab row (the cell's Trace / Demixing is a switch, not a second row): Run, Cell, QC,
    // History, Compute and Settings, then More with the diagnostics.
    const lists = root.querySelectorAll('[role="tablist"]');
    expect(lists).toHaveLength(1);
    const tabs = [...lists[0].querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Run',
      'Cell',
      'QC',
      'History',
      'Compute',
      'Settings',
      'More▾',
    ]);
    const more = root.querySelector<HTMLButtonElement>('[data-testid="tab-more"]')!;
    expect(more).toBe(tabs[6]);
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    expect(root.querySelector('[data-testid="tab-more-menu"]')).toBeNull();
    const selected = () => tabs.find((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected()?.textContent).toBe('Run');
    expect(selected()?.tabIndex).toBe(0);
    expect(tabs[1].tabIndex).toBe(-1);
    // Each tab controls its panel; only the shown panels and the kept ones are in the DOM.
    const panel = document.getElementById(selected()!.getAttribute('aria-controls')!)!;
    expect(panel.getAttribute('role')).toBe('tabpanel');
    expect(panel.querySelector('[data-testid="pipeline-status"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="qc-table"]')).toBeNull();
    // Arrow keys move along the row and select.
    tabs[0].focus();
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(selected()?.textContent).toBe('Cell');
    tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(selected()?.textContent).toBe('QC');
    expect(root.querySelector('[data-testid="qc-table"]')).not.toBeNull();
    // End reaches More without opening it; Enter opens its menu of the diagnostics.
    tabs[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(selected()?.textContent).toBe('QC');
    more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const menu = root.querySelector('[data-testid="tab-more-menu"]')!;
    expect(menu.getAttribute('role')).toBe('menu');
    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    expect(items.map((t) => t.textContent)).toEqual(['Correlation', 'Flat field', 'Raw file']);
    expect(items.map((t) => t.dataset.testid)).toEqual(['tab-corr', 'tab-flatfield', 'tab-raw']);
    items[2].click();
    // The menu closes; More is the selected tab and shows the diagnostics tab it holds.
    expect(root.querySelector('[data-testid="tab-more-menu"]')).toBeNull();
    expect(selected()).toBe(more);
    expect(more.textContent).toBe('Raw file▾');
    expect(more.tabIndex).toBe(0);
    expect(document.getElementById(more.getAttribute('aria-controls')!)?.dataset.tab).toBe('raw');
    // Run stays mounted (hidden) while another tab is shown: its state is kept.
    expect(root.querySelector('[data-testid="pipeline-status"]')).not.toBeNull();
    expect(localStorage.getItem('cala.sideTab.run')).toBe('raw');
  });

  it('opens the run page on the remembered tab', async () => {
    localStorage.setItem('cala.sideTab.run', 'qc');
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pick(root, [makeFile('0.avi', new Uint8Array(4))]);
    await vi.waitFor(() => expect(root.querySelector('[data-testid="tab-qc"]')).not.toBeNull());
    expect(root.querySelector('[data-testid="tab-qc"]')?.getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(localStorage.getItem('cala.sideTab.run')).toBe('qc');
  });

  it('toggles play and pause', async () => {
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pick(root, [makeFile('0.avi', new Uint8Array(4))]);
    await vi.waitFor(() => expect(root.querySelector('.cala-viewer__play')).not.toBeNull());

    const play = root.querySelector<HTMLButtonElement>('.cala-viewer__play')!;
    expect(play.getAttribute('aria-label')).toBe('Play');
    play.click();
    expect(play.getAttribute('aria-label')).toBe('Pause');
    // Playback advances through the worker at the recording's frame rate.
    await vi.waitFor(() => expect(fake.readFrame).toHaveBeenCalledWith(2), { timeout: 2000 });
    play.click();
    expect(play.getAttribute('aria-label')).toBe('Play');
  });

  it('shows an error from the frame source and stays on the setup page', async () => {
    fake.open.mockRejectedValue(new Error('0.avi: compressed codec MJPG'));
    const root = mount();
    await pick(root, [makeFile('0.avi', new Uint8Array(4))]);
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="run-refused"]')?.textContent).toContain('MJPG'),
    );
    expect(root.querySelector('[data-testid="project-view"]')).not.toBeNull();
    expect(root.querySelector('.dashboard-shell')).toBeNull();
    // No run is left going: Run can be pressed again.
    expect(root.querySelector<HTMLButtonElement>('[data-testid="run-start"]')!.disabled).toBe(
      false,
    );
  });

  it('shows why a Run did not start when the project folder cannot be written', async () => {
    fake.open.mockResolvedValue(INFO);
    const root = new MemDir('rec');
    await root.put('0.avi', 'avi');
    Object.assign(root, {
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
    });
    (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () => root;
    onTestFinished(() => {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
    const app = mount();
    app.querySelector<HTMLElement>('.drop-zone')!.click();
    await vi.waitFor(() => expect(app.querySelector('[data-testid="run-start"]')).not.toBeNull());
    // The folder went away after it was opened: the project file cannot be written.
    root.getDirectoryHandle = async () => {
      throw new DOMException('A requested file or directory could not be found.', 'NotFoundError');
    };
    run(app);
    await vi.waitFor(() =>
      expect(app.querySelector('[data-testid="run-refused"]')?.textContent).toContain(
        'could not be found',
      ),
    );
    expect(fake.open).not.toHaveBeenCalled();
    expect(app.querySelector<HTMLButtonElement>('[data-testid="run-start"]')!.disabled).toBe(false);
  });

  it('returns to the picker from "Open another folder"', async () => {
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pick(root, [makeFile('0.avi', new Uint8Array(4))]);
    await vi.waitFor(() => expect(root.querySelector('.dashboard-shell')).not.toBeNull());
    leave(root);
    expect(window.confirm).toHaveBeenCalledWith(LEAVE_MESSAGE);
    expect(root.querySelector('.drop-zone')).not.toBeNull();
    // Off the run page nothing is at stake any more.
    expect(atRisk()).toBe(false);
  });

  it('stays on the run page when leaving a running run is not confirmed', async () => {
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pick(root, [makeFile('0.avi', new Uint8Array(4))]);
    await vi.waitFor(() => expect(root.querySelector('.dashboard-shell')).not.toBeNull());
    answerConfirm(false);
    root.querySelector<HTMLButtonElement>('.compact-header__brand-button')!.click();
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(root.querySelector('.dashboard-shell')).not.toBeNull();
  });
});

describe('App open-folder control', () => {
  it('says files are read locally', () => {
    const root = mount();
    expect(root.querySelector('[data-testid="local-note"]')?.textContent).toContain(
      'never leave your computer',
    );
  });

  it('uses the directory picker when available, and shows nothing on cancel', async () => {
    const show = vi.fn(async () => {
      throw new DOMException('cancelled', 'AbortError');
    });
    (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = show;
    try {
      const root = mount();
      root.querySelector<HTMLElement>('.drop-zone')!.click();
      await vi.waitFor(() => expect(show).toHaveBeenCalledWith({ mode: 'read' }));
      await Promise.resolve();
      expect(root.querySelector('[role="alert"]')).toBeNull();
    } finally {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    }
  });

  it('shows an error when the picker is refused', async () => {
    (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () => {
      throw new DOMException('Permission denied', 'NotAllowedError');
    };
    try {
      const root = mount();
      root.querySelector<HTMLElement>('.drop-zone')!.click();
      await vi.waitFor(() =>
        expect(root.querySelector('[role="alert"]')?.textContent).toContain('Permission denied'),
      );
    } finally {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    }
  });
});

describe('App: video series chooser', () => {
  const avis = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => makeFile(`${prefix}${i}.avi`, new Uint8Array(4), 'rec'));

  async function pickNoWait(root: HTMLElement, files: File[]): Promise<void> {
    const input = root.querySelector<HTMLInputElement>('[data-testid="folder-input"]')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('opens msCam without asking when a behavCam series sits beside it', async () => {
    fake.open.mockResolvedValue(INFO);
    const root = mount();
    const files = [...avis('behavCam', 2), ...avis('msCam', 3)];
    await pick(root, files);
    expect(root.querySelector('[data-testid="series-chooser"]')).toBeNull();
    expect(fake.open).toHaveBeenCalledTimes(1);
  });

  it('asks which series to open when two are ambiguous, then opens the pick', async () => {
    fake.open.mockResolvedValue(INFO);
    const root = mount();
    const a = avis('camA', 2);
    const b = avis('camB', 5);
    await pickNoWait(root, [...a, ...b]);
    const chooser = await vi.waitFor(() => {
      const el = root.querySelector('[data-testid="series-chooser"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(fake.open).not.toHaveBeenCalled();
    const options = [
      ...chooser.querySelectorAll<HTMLButtonElement>('[data-testid="series-option"]'),
    ];
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining('camB*.avi'),
      expect.stringContaining('camA*.avi'),
    ]);
    expect(options[0].textContent).toContain('5 files');
    expect(options[0].textContent).toContain('rec');
    // Native buttons: keyboard-operable (Tab, Enter, Space) without extra handlers.
    expect(options.every((o) => o.tagName === 'BUTTON' && o.type === 'button')).toBe(true);

    options[1].click();
    await vi.waitFor(() => expect(root.querySelector('[data-testid="run-start"]')).not.toBeNull());
    expect(fake.open).not.toHaveBeenCalled();
    run(root);
    await vi.waitFor(() => expect(fake.open).toHaveBeenCalled());
    const opened = fake.open.mock.calls[0][0] as { relPath: string }[];
    expect(opened.map((e) => e.relPath)).toEqual(a.map((f) => `rec/${f.name}`));
    expect(root.querySelector('[data-testid="series-chooser"]')).toBeNull();
  });

  it('cancel leaves the chooser without opening', async () => {
    const root = mount();
    await pickNoWait(root, [...avis('camA', 2), ...avis('camB', 2)]);
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="series-chooser"]')).not.toBeNull(),
    );
    root.querySelector<HTMLButtonElement>('[data-testid="series-cancel"]')!.click();
    await vi.waitFor(() => expect(root.querySelector('[data-testid="series-chooser"]')).toBeNull());
    expect(fake.open).not.toHaveBeenCalled();
  });
});

describe('App: one open path', () => {
  const v4 = (day: string, n: number) => [
    ...Array.from({ length: n }, (_, i) =>
      makeFile(`${i}.avi`, new Uint8Array(4), `data/${day}/12_00_00/My_V4_Miniscope`),
    ),
    makeFile('0.avi', new Uint8Array(4), `data/${day}/12_00_00/BehavCam_0`),
    makeFile(
      'metaData.json',
      JSON.stringify({ recordingStartTime: { msecSinceEpoch: day === 'day1' ? 2000 : 1000 } }),
      `data/${day}/12_00_00`,
    ),
  ];
  const pickFolder = (root: HTMLElement, files: File[]) => {
    const input = root.querySelector<HTMLInputElement>('[data-testid="folder-input"]')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  it('a parent folder of sessions opens as a project table', async () => {
    fake.probe.mockImplementation(async (sessions: unknown[]) =>
      sessions.map((_, i) => ({ info: { ...INFO, width: i === 0 ? 4 : 5 } })),
    );
    const root = mount();
    pickFolder(root, [...v4('day1', 2), ...v4('day2', 3)]);
    const rows = await vi.waitFor(() => {
      const el = root.querySelectorAll('[data-testid="project-row"]');
      expect(el).toHaveLength(2);
      return [...el];
    });
    expect(fake.open).not.toHaveBeenCalled();
    // The behaviour camera is not a session.
    const text = rows.map((r) => r.textContent).join(' ');
    expect(text).toContain('day1/12_00_00/My_V4_Miniscope');
    expect(text).toContain('day2/12_00_00/My_V4_Miniscope');
    expect(root.querySelector('[data-testid="session-setup"]')).toBeNull();
  });

  it('one recording opens on its setup page; Run starts its project run', async () => {
    // As shipped: look-back and the flat field on (jsdom has the workers of neither).
    lookback.blocked = null;
    const flat = fake as { subscribeFlatField?: () => () => void };
    flat.subscribeFlatField = () => () => {};
    onTestFinished(() => {
      lookback.blocked = 'No look-back worker in jsdom.';
      delete flat.subscribeFlatField;
    });
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pickSetup(root, v4('day1', 2));
    expect(fake.probe).toHaveBeenCalledTimes(1);
    // The same setup page as a project of many sessions: its one session, the settings, Run.
    expect(root.querySelectorAll('[data-testid="project-row"]')).toHaveLength(1);
    expect(root.querySelector('[data-testid="setup-settings"]')).not.toBeNull();
    expect(fake.open).not.toHaveBeenCalled();
    run(root);
    await vi.waitFor(() => expect(fake.startPipeline).toHaveBeenCalled());
    expect(fake.open).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[data-testid="back-to-project"]')!.textContent).toBe(
      'Back to setup',
    );
    // The project's run builds the engine of the default settings (on a recording, Look-back Off).
    await initTestWasm();
    const { paramsLayer } = fake.startPipeline.mock.calls[0][0] as { paramsLayer: ParamsLayer };
    const json = resolveRunParams(paramsLayer, { fps: 20, width: 600, height: 600 });
    expect(runParams(json).engine).toEqual(recordingGolden(20));
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="session-run-root"]')?.textContent).toContain(
        'calab-project/runs/',
      ),
    );
    expect(root.querySelector('[data-testid="multi-session"]')).toBeNull();
  });

  it('shows a failed project update beside the run status', async () => {
    const record = vi
      .spyOn(ProjectWriter.prototype, 'record')
      .mockRejectedValue(new Error('Index locked.'));
    onTestFinished(() => record.mockRestore());
    fake.open.mockResolvedValue(INFO);
    fake.readFrame.mockImplementation(async () => new Uint8Array(12));
    const root = mount();
    await pickSetup(root, v4('day1', 2));
    run(root);
    await vi.waitFor(() =>
      expect(
        root.querySelector('[data-testid="session-run-progress-error"]')?.textContent,
      ).toContain('Index locked.'),
    );
  });
});

describe('App: animal project', () => {
  const days = ['2026_11_10', '2026_11_11', '2026_11_12'];
  const sid = (d: string) => `${d}/09_00_00/My_V4_Miniscope`;
  const animalFiles = () =>
    days.flatMap((d, i) => [
      makeFile('0.avi', new Uint8Array(4), `mouse1/${d}/09_00_00/My_V4_Miniscope`),
      makeFile(
        'metaData.json',
        JSON.stringify({ recordingStartTime: { msecSinceEpoch: Date.UTC(2026, 10, 10 + i, 9) } }),
        `mouse1/${d}/09_00_00`,
      ),
    ]);
  /** Two earlier separate runs of the first session, as their run folders hold them. */
  const runFiles = () =>
    [
      ['r1', '2026-11-12T00:00:00.000Z'],
      ['r2', '2026-11-13T00:00:00.000Z'],
    ].map(([run, created]) =>
      makeFile(
        'calab-run.json',
        fileText(
          'run',
          calaRunFile({
            id: run,
            project: null,
            plan: null,
            status: 'finished',
            stopped: null,
            created,
            updated: created,
            version: 'test',
            joint: false,
            record: {
              stages: [
                { stage: 'discover', outcome: 'done' },
                { stage: 'extract', outcome: 'done' },
              ],
            },
            sessions: [
              {
                stream: sid(days[0]),
                info: null,
                record: {
                  index: 0,
                  name: sid(days[0]),
                  dir: `mouse1/${sid(days[0])}`,
                  resultsPath: sid(days[0]),
                  startFrame: 0,
                  frames: 800,
                  fps: 20,
                  recordingStartMs: null,
                  status: 'written',
                },
                written: { cells: 4, libraryVersion: 2, created },
              },
            ],
          }),
        ),
        `mouse1/calab-project/runs/${run}`,
      ),
    );
  const openProject = (root: HTMLElement, files: File[]) => {
    const input = root.querySelector<HTMLInputElement>('[data-testid="folder-input"]')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const rows = (root: HTMLElement) => [
    ...root.querySelectorAll<HTMLTableRowElement>('[data-testid="project-row"]'),
  ];

  beforeEach(() => {
    fake.probe.mockImplementation(async (sessions: unknown[]) =>
      sessions.map(() => ({ info: { ...INFO, frameCount: 800 } })),
    );
  });

  it('shows every session with its status, current result and shared ids', async () => {
    const root = mount();
    openProject(root, [...animalFiles(), ...runFiles()]);
    await vi.waitFor(() => expect(rows(root)).toHaveLength(3));
    const [first, second] = rows(root);
    expect(first.textContent).toContain(sid(days[0]));
    expect(first.textContent).toContain('800 frames, 0:40');
    expect(first.querySelector('[data-testid="cell-discover"]')!.textContent).toBe('done');
    expect(first.querySelector('[data-testid="cell-refine"]')).toBeNull();
    expect(first.querySelector('[data-testid="cell-current"]')!.textContent).toContain('run r2');
    expect(first.querySelector('[data-testid="cell-ids"]')!.textContent).toBe('own');
    expect(second.querySelector('[data-testid="cell-current"]')!.textContent).toBe('Not run');
    expect(root.querySelector('[data-testid="project-warning"]')).toBeNull();
    expect(fake.open).not.toHaveBeenCalled();
    // The same setup page as one recording: the settings, with Save as project defaults.
    expect(root.querySelector('[data-testid="setup-settings"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="config-save-defaults"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="config-session-only"]')).toBeNull();
    expect(root.querySelector('[data-testid="run-start"]')).toBeNull();
    expect(root.querySelector('[data-testid="plan-start"]')!.textContent).toBe('Run plan');
  });

  it('sets an older result current from the details', async () => {
    const root = mount();
    openProject(root, [...animalFiles(), ...runFiles()]);
    await vi.waitFor(() => expect(rows(root)).toHaveLength(3));
    rows(root)[0].querySelector<HTMLButtonElement>('[data-testid="row-details"]')!.click();
    const items = await vi.waitFor(() => {
      const el = root.querySelectorAll('[data-testid="result-item"]');
      expect(el).toHaveLength(2);
      return el;
    });
    expect(items[0].textContent).toContain('run r2 (current)');
    expect(items[0].textContent).toContain('mouse1/calab-project/runs/r2/');
    items[1].querySelector<HTMLButtonElement>('[data-testid="set-current"]')!.click();
    await vi.waitFor(() =>
      expect(rows(root)[0].querySelector('[data-testid="cell-current"]')!.textContent).toContain(
        'run r1',
      ),
    );
  });

  it('builds a run plan from selected rows', async () => {
    const root = mount();
    openProject(root, animalFiles());
    await vi.waitFor(() => expect(rows(root)).toHaveLength(3));
    const chain = root.querySelector<HTMLButtonElement>('[data-testid="plan-chain"]')!;
    expect(chain.disabled).toBe(true);
    const select = (i: number) => {
      const box = rows(root)[i].querySelector<HTMLInputElement>('[data-testid="row-select"]')!;
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    };
    select(0);
    select(1);
    await vi.waitFor(() => expect(chain.disabled).toBe(false));
    chain.click();
    select(2);
    root.querySelector<HTMLButtonElement>('[data-testid="plan-separate"]')!.click();
    const groups = await vi.waitFor(() => {
      const el = root.querySelectorAll('[data-testid="plan-group"]');
      expect(el).toHaveLength(2);
      return el;
    });
    expect(groups[0].textContent).toContain('Joint: 2 sessions');
    expect(groups[1].textContent).toContain('Separate: 1 session');
    expect(root.querySelector<HTMLButtonElement>('[data-testid="plan-start"]')!.disabled).toBe(
      false,
    );
    root.querySelectorAll<HTMLButtonElement>('[data-testid="plan-remove"]')[0].click();
    await vi.waitFor(() =>
      expect(root.querySelectorAll('[data-testid="plan-group"]')).toHaveLength(1),
    );
    root.querySelector<HTMLButtonElement>('[data-testid="project-close"]')!.click();
    await vi.waitFor(() => expect(root.querySelector('.drop-zone')).not.toBeNull());
  });

  it("a plan whose session cannot be opened stops with the open's cause", async () => {
    fake.open.mockRejectedValue(new Error('0.avi: compressed codec MJPG'));
    const root = mount();
    openProject(root, animalFiles());
    await vi.waitFor(() => expect(rows(root)).toHaveLength(3));
    for (const i of [0, 1]) {
      const box = rows(root)[i].querySelector<HTMLInputElement>('[data-testid="row-select"]')!;
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const separate = root.querySelector<HTMLButtonElement>('[data-testid="plan-separate"]')!;
    await vi.waitFor(() => expect(separate.disabled).toBe(false));
    separate.click();
    const start = root.querySelector<HTMLButtonElement>('[data-testid="plan-start"]')!;
    await vi.waitFor(() => expect(start.disabled).toBe(false));
    start.click();
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="plan-stopped"]')?.textContent).toContain('MJPG'),
    );
    expect(fake.startPipeline).not.toHaveBeenCalled();
    expect(root.querySelector('.dashboard-shell')).toBeNull();
  });

  it('offers one project per animal for an experiment folder', async () => {
    const root = mount();
    const files = ['m1', 'm2'].flatMap((m) =>
      days
        .slice(0, 2)
        .map((d) => makeFile('0.avi', new Uint8Array(4), `exp/${m}/${d}/09_00_00/My_V4_Miniscope`)),
    );
    openProject(root, files);
    const options = await vi.waitFor(() => {
      const el = root.querySelectorAll<HTMLButtonElement>('[data-testid="split-option"]');
      expect(el).toHaveLength(2);
      return el;
    });
    options[1].click();
    await vi.waitFor(() => expect(rows(root)).toHaveLength(2));
    expect(root.querySelector('[data-testid="project-name"]')!.textContent).toBe('m2');
    expect(rows(root)[0].textContent).toContain(sid(days[0]));
  });
});
