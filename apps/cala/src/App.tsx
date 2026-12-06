import type { Component } from 'solid-js';
import {
  clearResultExported,
  exportInProgress,
  resultAtRisk,
  resultExported,
} from './lib/export-state.ts';
import { createEffect, createSignal, For, on, onCleanup, Show, untrack } from 'solid-js';
import {
  Badge,
  CompactHeader,
  DashboardShell,
  HelpTip,
  MeterRow,
  confirmLeave,
  useLeaveGuard,
} from '@calab/ui';
import { ThemeMenu } from './components/ThemeMenu.tsx';
import { soul } from './lib/soul.ts';
import { focusPageTitle } from './lib/focus.ts';
import { AuthCallback, CommunityAuthMenu, FeedbackMenu, isAuthCallback } from '@calab/community-ui';
import {
  authLoading,
  donationAuthError,
  donationAuthLoading,
  donationEnabled,
  donationUser,
  initDonationAuth,
  isDonationAuthReturn,
  user,
} from '@calab/community';
import { createFrameClient } from './lib/frame-client.ts';
import { createViewerStore, FALLBACK_PLAYBACK_FPS } from './lib/viewer-store.ts';
import { createPipelineStore } from './lib/pipeline-store.ts';
import { createCellStore } from './lib/cell-store.ts';
import { extractQc, QC_SCOPE_DEFAULT } from './lib/extract-qc.ts';
import { loadSpanStats } from './lib/extract-qc-wasm.ts';
import { binnedSize, effectiveFps, spatialBinningOf, type RunParams } from './lib/run-params.ts';
import type { QcSnapshot } from './lib/qc.ts';
import { createCompressClient } from './lib/compress-client.ts';
import { helpersFor } from './lib/compress-pool.ts';
import { createCompressStore, FactorWatchdog, factorsBlocked } from './lib/compress-store.ts';
import { createFactorExtract } from './lib/factor-extract.ts';
import {
  FACTOR_BYTES_PER_PIXEL_FRAME,
  FACTOR_QUOTA_SHARE,
  fileFactorNotes,
} from './lib/factor-run.ts';
import { FACTOR_STALL_TEXT, FactorSettle, FileSettleChoice } from './lib/factor-settle.ts';
import { factorName, STOPPED_TEXT } from './lib/compress-runner.ts';
import { parsePageFlags } from './lib/page-flags.ts';
import { createPass2Store, replayBlocked } from './lib/pass2-store.ts';
import {
  createStageLog,
  perMinute,
  stageAvailability,
  type StageActivity,
  type StageName,
  type StageRun,
} from './lib/run-stages.ts';
import { createPeriodicReview, reviewWorkers } from './lib/review-pool.ts';
import type { CompressToReview } from './workers/review-types.ts';
import { createReviewStore, REVIEW_EVERY_WINDOWS, reviewEvery } from './lib/review-store.ts';
import { createFinalReview, finalBands } from './lib/final-review.ts';
import {
  candidateCentres,
  historyFrames,
  recentWindows,
  reviewOn,
  type CandidateCentre,
} from './lib/review-history.ts';
import { createIndexedDbFlatFieldCache } from './lib/flat-field-cache.ts';
import { createSlowClient, PARALLEL_FORWARD_BUFFERS } from './lib/slow-client.ts';
import { threadBudget } from './lib/thread-budget.ts';
import { FovPanel, pipelineFovSource } from './components/FovPanel.tsx';
import { SelectedCellPanel } from './components/CellsPanel.tsx';
import { BoundaryBadge } from './components/BoundaryBadge.tsx';
import { detailTabs, SideColumn } from './components/SideTabs.tsx';
import { createQcTableState } from './components/QcTable.tsx';
import { createSideTab, showPickedCell } from './lib/side-tab.ts';
import { OpenFolder } from './components/OpenFolder.tsx';
import { configuredExampleUrl } from './lib/example-recording.ts';
import { UrlFile } from './lib/url-file.ts';
import { formatMB, startTrafficMeter } from './lib/range-traffic.ts';
import { RunPanel } from './components/RunPanel.tsx';
import { Compute } from './components/Compute.tsx';
import { SettingsTab } from './components/SettingsTab.tsx';
import { ExportMenu } from './components/ExportMenu.tsx';
import { createLiveResult } from './lib/live-export.ts';
import { extractQcError, extractQcLanded, qcBasis, type ExtractQcRun } from './lib/qc-view.ts';
import type { LiveResultState } from './lib/session-run.ts';
import { RunRail, type RailSession } from './components/RunRail.tsx';
import { createFovLayout } from './lib/fov-layout.ts';
import { createRunHistory } from './lib/run-history.ts';
import { createHistoryUi, HistoryExpanded } from './components/HistoryPanel.tsx';
import { toSessionInput, type SessionCandidate } from './lib/sessions.ts';
import { createMultiRun } from './lib/multi-run.ts';
import { setupAnalyticsEffects } from './lib/analytics-integration.ts';
import { sessionBoundaries, sessionOfFrame } from './lib/frame-source.ts';
import { supportsDirectoryPicker } from './lib/directory-picker.ts';
import { ProjectView } from './components/ProjectView.tsx';
import { createProjectStore, type ProjectOpen } from './lib/project-store.ts';
import { createIdbDraftStore, createOpfsRunCopyStore } from './lib/browser-store.ts';
import { SavedRuns } from './components/SavedRuns.tsx';
import type { RunFile, StreamResult } from '@calab/project';
import {
  createIndexedDbRecentStore,
  rememberProject,
  type RecentProject,
} from './lib/recent-projects.ts';
import { LIBRARY_MODE_LABEL } from './lib/session-run.ts';
import { createLookbackClient } from './lib/lookback-client.ts';
import type { ReplayInputs } from './lib/replay-frames.ts';
import type { LookbackSource } from './workers/lookback-types.ts';
import { loadSpeedSettings } from './lib/speed-track.ts';
import { PACE_SLACK } from './lib/frame-pacer.ts';
import { PACE_BATCH } from './lib/pipeline-plan.ts';
import { FLOOR, TRACKER } from './lib/speed-floor.ts';
import { LOOKBACK } from './lib/slow-runner.ts';
import { BG_SETTLE, noiseMap, SETTLE, settleChange, unitFootprints } from './lib/settle.ts';
import { GOVERNOR } from './lib/settle-governor.ts';
import {
  gatherRunRecord,
  primeRunRecordContext,
  RunTrace,
  settingsFromRecord,
  type RunRecordExtras,
  type RunRecordSources,
} from './lib/run-provenance.ts';
import type { LibraryView } from './workers/slow-types.ts';
import { DISCOVER_ONLY_EXPORT_NOTE, pixelScaleOf, type ExportInput } from './lib/export.ts';
import type { ProjectResult } from './lib/project-index.ts';
import { openResult, type LoadedResult } from './lib/result-file.ts';
import { plannedSeedLink, prepareSeed, seedLink, type SeedRequest } from './lib/seed.ts';
import type { SeedPickerSource } from './components/SeedPicker.tsx';
import { CALA_APP, CALA_EXPORT_FILE } from './lib/cala-app.ts';
import { isRefusal, readConfigFile } from './lib/config-file.ts';
import { ResultView, type ResultFactors, type ResultOrigin } from './components/ResultView.tsx';
import { factorsUnavailable } from './lib/factor-inspect.ts';
import { FactorSource } from './lib/factor-source.ts';
import { factorFiles } from './lib/window-store.ts';
import { FactorWindow, initCalaWasm } from './lib/cala-wasm.ts';
import { DonatePanel, MyDonationsEntry } from './components/DonatePanel.tsx';
import { BrowseDonationsEntry } from './components/BrowseDonations.tsx';
import { createDonationStore } from './lib/donation-store.ts';
import type { DonationSource } from './workers/donation-types.ts';
import { errMsg } from './lib/errors.ts';

const App: Component = () => {
  // Magic-link redirect: show the sign-in confirmation instead of the app.
  // `isAuthCallback()` inspects window.location at mount time; the URL
  // doesn't change within a single component lifetime, so the early
  // return is safe.
  // A donation sign-in link (its own Supabase project) is confirmed against that project.
  // eslint-disable-next-line solid/components-return-once
  if (isDonationAuthReturn()) {
    return (
      <AuthCallback user={donationUser} loading={donationAuthLoading} error={donationAuthError} />
    );
  }
  // eslint-disable-next-line solid/components-return-once
  if (isAuthCallback()) return <AuthCallback user={user} loading={authLoading} />;

  // The page's URL flags, read once (`lib/page-flags.ts`).
  const flags = parsePageFlags(window.location.search);
  // The workers (and the files they hold) live as long as the app.
  const client = createFrameClient(undefined, {
    // Motion on the GPU or CPU, and frame links through the page: cala's choice unless `?gpu=` / `?relay=`.
    gpu: flags.gpu,
    relay: flags.relay,
  });
  const store = createViewerStore(client);
  // The run's history over stream time: fed by the cell and pipeline stores, read by the History views.
  const runHistory = createRunHistory();
  const historyUi = createHistoryUi(runHistory);
  const cells = createCellStore(undefined, undefined, runHistory);
  // Cell discovery runs in a worker of its own, fed directly by the frame
  // worker, with its tile visits spread over the spare cores.
  // `?visits=N`: that many visit workers (0 = the slow worker visits itself).
  // `?review`: the history review of whatever the run compresses, every 8 compressed
  // windows (`?review=N`: every N), in a worker of its own. One core is left for it.
  // A live stream settles and extracts on the factors Discover writes, and a recording
  // settles on the factors the GPU compresses while Discover runs, by default (`?factors=0`:
  // off); a recording's Extract replays the file (`EXTRACT_FILE_REASON`).
  // On a recording `?factors` runs as with `?compress`, and `?factors=file` compresses on
  // the CPU.
  const pageFactors = flags.factors;
  // The history review: each run's `factors.history_review` (Advanced, off by default) decides;
  // `?review` turns it on for every run and `?review=N` reviews every N windows, `?review=0` off.
  const reviewForce = pageFactors.review ? true : pageFactors.reviewOff ? false : undefined;
  const reviewWindows = reviewEvery(flags.review) ?? REVIEW_EVERY_WINDOWS;
  const runReviews = (params: string | undefined): boolean =>
    reviewForce ?? (params !== undefined && reviewOn(params));
  // The visit workers, the settle pool and the compress pool from one core count
  // (`lib/thread-budget.ts`). The settle pool: S more look-back workers that take only the
  // settle's chunks (worker 0 keeps need-driven look-back and the Final settle), started when a
  // run first goes below Max; `?debug&lbpool=S` overrides S (measurement). The compress pool: a
  // recording's windows are compressed by the compress worker and its helpers, few while
  // Discover reads and more after its last frame; `?debug&cpool=D,E` sets both (measurement).
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined;
  const threads = threadBudget(cores, {
    visits: flags.visits,
    // A core is left for the review only when the URL turns it on for every run: the counts are
    // fixed when the page loads, before any run's settings are known.
    review: reviewForce === true,
    lbpool: flags.lbpool,
    cpool: flags.cpool,
  });
  const slow = createSlowClient(
    client,
    (msg) => cells.onSlowMessage(msg),
    undefined,
    threads.visitWorkers,
  );
  // `?noqc`: run without online quality control (to measure its cost).
  // `?compress`: also compress the preprocessed frames into low-rank factors, window by
  // window, in a worker of its own (windows and factors are files in OPFS).
  const compress = pageFactors.compressWorker
    ? createCompressStore(cells, () => pipeline.plan()?.boundaries ?? [])
    : undefined;
  // The compress worker asks for a review every few windows; the main thread runs it over band
  // workers (`review-pool.ts`), and the cells it finds go to the slow loop, on probation.
  // `?debug`: every candidate passed to the slow loop, with the review it came from (`__cala.reviewed`).
  const reviewedLog: ({ source: 'periodic' | 'final' } & CandidateCentre)[] | null = flags.debug
    ? []
    : null;
  const applyReviewed =
    (source: 'periodic' | 'final') =>
    (session: number, candidates: Float32Array): void => {
      reviewedLog?.push(...candidateCentres(candidates).map((c) => ({ source, ...c })));
      slow.addReviewed(session, candidates);
    };
  const review = pageFactors.compressWorker
    ? createReviewStore(reviewWindows, applyReviewed('periodic'))
    : undefined;
  const bandWorker = () =>
    new Worker(new URL('./workers/review-band-worker.ts', import.meta.url), { type: 'module' });
  const periodic = review
    ? createPeriodicReview({
        makeWorker: bandWorker,
        concurrency: reviewWorkers(cores),
        toMain: (msg) => review.onMessage(msg),
      })
    : undefined;
  const reviewChannel = periodic ? new MessageChannel() : undefined;
  if (reviewChannel && periodic) {
    reviewChannel.port2.onmessage = (e: MessageEvent<CompressToReview>) => periodic.handle(e.data);
  }
  // At Discover's end, one more review over the last minutes, in bands over several workers,
  // before the Final settle starts (`final-review.ts`).
  const finalReview = review
    ? createFinalReview({
        makeWorker: bandWorker,
        apply: applyReviewed('final'),
      })
    : undefined;
  const lbPool = threads.settlePool;
  const cpool = threads.compressPool;
  const compressHelpers = helpersFor(cpool);
  const compressClient = compress
    ? createCompressClient(
        client,
        (msg) => compress.onMessage(msg),
        undefined,
        review && reviewChannel
          ? {
              port: reviewChannel.port1,
              every: review.every,
              ...(reviewForce !== undefined ? { force: reviewForce } : {}),
            }
          : undefined,
        compressHelpers > 0 ? { count: compressHelpers } : undefined,
      )
    : undefined;
  // Look-back: Discover refines footprints as it goes by re-reading past frames in a
  // worker of its own, and settles at the end (the Final settle).
  // A recording on disk (one session or a Joint run of several) only.
  const lookbackClient = createLookbackClient({
    slow,
    pool: lbPool,
    source: () => store.source(),
    blocked: () => {
      const i = store.info();
      if (!i) return 'Open a recording first.';
      if (i.live) return 'Look-back needs a recording on disk (not a live stream).';
      return null;
    },
    onError: (session, message, worker) => {
      console.warn(`cala look-back worker ${worker} (session ${session}): ${message}`);
      runHistory.log({
        frame: pipeline.processed(),
        kind: 'warning',
        detail:
          worker > 0
            ? `Look-back worker ${worker} stopped: ${message} Need-driven look-back continues.`
            : `Look-back: ${message}`,
      });
    },
  });
  // `?flatfield=0`: start with the sensor flat field off (to compare frame rates).
  /** Export files picked as a seed source (by name; `seed.from.file`), while the page is open. */
  const seedFiles = new Map<string, File>();
  /** A seed's source: the export of a run of the open project, or a picked export file. */
  async function openSeedSource(
    from: SeedRequest['from'],
  ): Promise<{ result: LoadedResult; artifact: string }> {
    if (from.file) {
      const f = seedFiles.get(from.file);
      if (!f) throw new Error(`Pick ${from.file} again: the file is no longer open.`);
      return { result: await openResult(f, f.name), artifact: f.name };
    }
    const r = project
      .index()
      ?.results.find(
        (x) =>
          x.app === CALA_APP &&
          x.run === from.run &&
          (from.stream === null || x.stream === from.stream),
      );
    if (!r) throw new Error(`The seed run ${from.run} has no result in this project.`);
    const file = await project.resultFile({ export_path: r.path });
    return { result: await openResult(file, r.stream ?? undefined), artifact: CALA_EXPORT_FILE };
  }
  /** The setup page's seed picker: the project's results, picked files, and a look at each. */
  const seedPicker: SeedPickerSource = {
    results: () =>
      [...(project.index()?.results ?? [])]
        .filter((r): r is StreamResult => r.app === CALA_APP && r.stream !== null)
        .sort((a, b) => (a.created < b.created ? 1 : -1))
        .map((r) => ({ run: r.run, stream: r.stream, cells: r.cells, created: r.created })),
    unlistedNote: () =>
      project.canWrite()
        ? null
        : "Runs saved as zip downloads aren't listed here: this browser can't read them back. Unzip one and pick its cala-export.npz with “An export file…”.",
    addFile: (f) => {
      seedFiles.set(f.name, f);
      return f.name;
    },
    inspect: async (from) => {
      const { result } = await openSeedSource(from);
      return {
        cells: result.ids.length,
        qcPass: result.qc ? result.qc.rows.filter((r) => r.pass).length : null,
        reference: result.images.some((i) => i.key === 'fov_mean'),
        skirts: result.library.skirt !== undefined,
      };
    },
  };
  const pipeline = createPipelineStore(
    client,
    flags.flatFieldOff ? { flatField: false } : {},
    undefined,
    cells,
    !flags.noqc,
    slow.visitWorkers > 0 ? PARALLEL_FORWARD_BUFFERS : undefined,
    {
      // The sensor flat field is stored per device in this browser (IndexedDB).
      cache: createIndexedDbFlatFieldCache(),
      identity: () => {
        const i = store.info();
        if (!i) return null;
        return {
          width: i.width,
          height: i.height,
          ...(i.device ? { device: i.device } : {}),
          ...(i.live ? { live: true } : {}),
          ...(!i.live && Number.isFinite(i.frameCount) ? { frames: i.frameCount } : {}),
          ...(i.live?.name ? { liveName: i.live.name } : {}),
          folder: store.label(),
        };
      },
    },
    runHistory,
    compress && review
      ? {
          skip: (reason: string) => compress.skip(reason),
          heldBytes: () => compress.heldBytes(),
          reset(session) {
            compress.reset(session);
            review.reset(session);
            finalReview?.reset();
          },
        }
      : compress,
    lookbackClient,
    // Workers ended after the previous run (`releaseAfterDiscover`, `releaseAfterExtract`).
    async () => {
      compressClient?.helpersReady();
      await slow.ready();
    },
    // Seeded and Apply runs: the past result is a run of the open project, or a picked export.
    {
      prepare: (request) => prepareSeed(request, openSeedSource),
      send: (session, wire) => slow.seed(session, wire),
    },
    // Read at each run's start (`streamed` is set as a recording opens).
    () => streamed(),
  );
  // The compress and review workers' busy time joins the work readings (the worker squares).
  if (compress) {
    createEffect(
      on(compress.status, (st) => {
        if (st?.busy) pipeline.noteSideBusy('compress', st.busy);
      }),
    );
  }
  if (review) {
    createEffect(
      on(review.status, (st) => {
        if (st?.busy) pipeline.noteSideBusy('review', st.busy);
      }),
    );
  }
  // The Speed block's saved settings (mode, last Fixed speed, Background settle cap); the URL
  // parameters below win for this page.
  const speed = loadSpeedSettings();
  // Each mode's value first (remembered while another mode is chosen), then the mode.
  pipeline.setSpeedParam('fps', speed.fixedFps, 'setting');
  pipeline.setSpeedParam('curve', speed.preset, 'setting');
  pipeline.setSpeedParam('auto_budget', speed.autoBudget, 'setting');
  pipeline.setSpeedParam('mode', speed.mode, 'setting');
  if (speed.cap === 0) pipeline.setBgSettleOn(false);
  else pipeline.setBgSettleCeiling(speed.cap);
  // Look-back (with its Final settle) is on by default for recordings; `?lookback=0` turns it off.
  if (flags.lookbackOff) pipeline.setLookback(false);
  if (pageFactors.factors) pipeline.setFactors(true);
  pipeline.setFactorsDefault(pageFactors.factorsDefault);
  pipeline.setCompressAsked(pageFactors.compressAsked);
  pipeline.setCompressPool(cpool);
  // `?debug&cbacklog=GB`: the cap on window files waiting for compression (measurement).
  if (flags.cbacklogGb > 0) pipeline.setCompressBacklogCap(flags.cbacklogGb * 2 ** 30);
  // `?debug&fextract=0`: Extract on factors on rebuilt frames, (measurement).
  pipeline.setFrameExtract(flags.frameExtract);
  // `?debug&lbpoolmax`: the settle pool starts at Max too (measurement: the pooled Final settle at Max).
  pipeline.setPoolAtMax(flags.poolAtMax);
  if (pageFactors.factorsFile)
    pipeline.setFactorsFile(true, () => {
      const s = store.source();
      const i = store.info();
      return s !== null && 'sessions' in s && i
        ? { sessionStarts: sessionBoundaries(i), frameCount: i.frameCount }
        : null;
    });
  pipeline.setFactorsGpu(pageFactors.factorsGpu);
  // `?debug&gpucheck=N`: the GPU's factors of the first N windows against the CPU's (measurement).
  pipeline.setGpuCheck(flags.gpucheck > 0 ? flags.gpucheck : 0);
  // Background settle (settle during Discover) is on under look-back whenever the target is
  // below Max; `csettle=0` turns it off, `csettle=yield` or `csettle=yieldN` feeds each answer
  // N frames at a time (1 by default), `csrate=1|0.5` lowers the cap from 2 re-read frames
  // per live frame.
  // The URL decides the settle when it says anything about it, over the Speed block's saved cap.
  if (flags.csettle) {
    pipeline.setBgSettleOn(flags.csettle.on, 'url');
    if (flags.csettle.yield !== null) pipeline.setBgSettleYield(flags.csettle.yield);
    if (flags.csettle.ceiling !== null) pipeline.setBgSettleCeiling(flags.csettle.ceiling, 'url');
  }
  // `?debug&needfirst` (measurement only): with one look-back worker, need-driven look-back
  // goes first and Background settle asks only when it has nothing to ask.
  if (flags.needFirst) pipeline.setBgSettleNeedFirst(true);
  // `?debug&repeatable=0|1` (measurement only): every start is not / is repeatable, whatever the
  // Repeatable setting says.
  if (flags.repeatable !== null) pipeline.setRepeatableDebug(flags.repeatable);
  // `?debug&visitrate=off|auto` (measurement only): no Discover visit cap and no hold (the
  // behaviour before the fixed visit rate), or the opt-in Auto schedule instead of the fixed rate (`lib/visit-rate.ts`).
  if (flags.visitRate !== null) pipeline.setVisitRateSetting(flags.visitRate);
  // `?debug&settlevisits=R` (measurement only): the frame engine's Final settle visit rate, visits per settle
  // frame; `off` hands out visits whenever a visit worker is free (the behaviour before).
  if (flags.settleVisits !== null) pipeline.setSettleVisitRate(flags.settleVisits);
  // `?debug&pacefps=30` (measurement only): read the recording at a stream's rate.
  if (flags.paceFps !== null) pipeline.setPaceFps(flags.paceFps, 'url');
  // `?debug`: log the time of each displayed frame change; `smooth=0` turns smooth playback off.
  if (flags.debug) {
    pipeline.setDisplayLog(true);
    if (flags.smoothOff) pipeline.setSmoothPlayback(false);
  }
  // ---- Run stages (docs/stages.md): Discover (look-back and Final settle), Extract ----
  const stageLog = createStageLog();
  const discoverActivity = (): StageActivity => {
    const st = pipeline.status();
    return st === 'starting' || st === 'paused' ? 'running' : st;
  };
  const stageInput = () => ({
    live: store.info()?.live !== undefined,
    discover: discoverActivity(),
    extract: pass2.status(),
    finalLibrary: cells.status()?.final ?? false,
    cells: cells.library()?.ids.length ?? 0,
    replayBlocked: pipeline.factorRun() ? null : replayBlocked(pipeline),
    liveFactors: pipeline.factorRun(),
  });
  const availability = () => stageAvailability(stageInput());
  // A live stream's Extract solves in the compress worker, on the factors.
  const factorExtract =
    compress && compressClient
      ? createFactorExtract(
          compress,
          compressClient,
          () => cells.session(),
          () => pipeline.factorRun(),
          () => pipeline.status() === 'done',
          () => pipeline.processed(),
        )
      : undefined;
  const pass2 = createPass2Store(client, pipeline, cells, undefined, factorExtract);
  // ---- Workers with no job left: ending a worker is what returns its WASM memory ----
  // Once Discover's final library is out, nothing talks to the slow worker, its visit workers or
  // the look-back workers until the next Discover start: Extract solves with the library the main
  // thread holds, and the export reads the slow loop's last status kept here. They end now, before
  // Extract's memory peak; the next start brings them back (`workersReady` above).
  let releasedFor = 0;
  createEffect(() => {
    const session = cells.session();
    if (cells.status()?.final !== true || session === releasedFor) return;
    releasedFor = session;
    lookbackClient.release?.();
    slow.release();
  });
  // A slow-worker error ends the run (`pipeline-store`); the workers that raised it are not reused,
  // so the next start brings up fresh ones.
  cells.onError(() => {
    lookbackClient.release?.();
    slow.release();
  });
  // A finished Extract on factors, or a finished Extract after the compressor wrote its last
  // window, leaves the compress helpers nothing to do until the next run, back-fill or Extract on
  // factors (`helpersReady`). A recording's Extract on the file can end while the helpers still
  // compress (no Final settle waited for them): they are kept then. The factor files stay for
  // the factors inspector.
  createEffect(
    on(
      () => pass2.status(),
      (st) => {
        if (st !== 'done') return;
        const source = untrack(pass2.result)?.source;
        if (source === 'factors' || (source === 'file' && untrack(() => compress?.status()?.final)))
          compressClient?.releaseHelpers();
      },
    ),
  );
  /** Log a stage event on the run's timeline (at the end of what Discover read). */
  const logStage = (stage: StageName, detail: string) =>
    runHistory.log({
      frame: pipeline.processed(),
      kind: 'stage',
      to: stage,
      detail,
      replay: false,
    });
  // Discover: a new run starts the stage log over; it ends with the final library.
  createEffect(
    on(
      () => pipeline.status(),
      (st) => {
        if (st === 'starting') {
          stageLog.reset();
          stageLog.begin('discover');
        } else if (st === 'error') {
          stageLog.end('discover', 'error', { frames: pipeline.processed() });
        }
      },
    ),
  );
  createEffect(() => {
    const slow = cells.status();
    const run = stageLog.last('discover');
    if (pipeline.status() !== 'done' || run?.outcome !== 'running') return;
    if (slow && !slow.final && slow.run <= 1) return;
    const c = slow?.counters;
    const frames = pipeline.processed();
    const data: Partial<StageRun> = {
      frames,
      cells: cells.library()?.ids.length ?? 0,
      libraryVersion: cells.library()?.version ?? 0,
      refines: c?.refines ?? 0,
      refinesPerMin: perMinute(c?.refines ?? 0, frames, cells.fps()),
      adds: c?.adds ?? 0,
      merges: c?.merges ?? 0,
      deletes: c?.deletes ?? 0,
      splits: c?.splits ?? 0,
      ...(pipeline.lookbackRun() ? { lookback: true } : {}),
      ...(slow?.lookback?.settle?.source === 'factors' ? { settleSource: 'factors' as const } : {}),
      ...(slow?.lookback?.settle?.source === 'file'
        ? { settleSource: 'file' as const, settleSourceReason: slow.lookback.settle.fileReason }
        : {}),
    };
    // A factor run's compress pool (format 7 only: with a settle source).
    const cs = compress?.status();
    if (data.settleSource && cs) {
      const pool = pipeline.runPool();
      data.compress = {
        workers: pool?.discover ?? 1,
        workersAfter: pool?.after ?? 1,
        behindFrames: cs.behindAtEnd ?? null,
        backlogPeakBytes: cs.backlogPeakBytes ?? 0,
        fpsAfter: cs.fpsAfter ?? null,
        ...(cs.window !== undefined ? { window: cs.window } : {}),
        ...(cs.ring !== undefined ? { ring: cs.ring } : {}),
        ...(cs.backend ? { backend: cs.backend } : {}),
        ...(cs.waitS !== undefined ? { waitS: cs.waitS, waits: cs.waits ?? 0 } : {}),
      };
    }
    // Every cell's live SNR on the final snapshot, independent of the round-robin.
    cells.settleLiveQc();
    stageLog.end('discover', 'done', data);
    logStage('discover', `Discover done: ${data.cells} cells`);
  });
  /** The run's frame rate (the recording's, or the override); null before either is known. */
  const runFps = (): number | null => pipeline.runParams()?.engine.fps ?? store.info()?.fps ?? null;
  /**
   * The frame the run's stages process, footprints and exports included: the recording `i`
   * binned by the run's `input.spatial_binning` (the recording's own size before a run has
   * resolved its params).
   */
  const runFrame = (i: { width: number; height: number }): { width: number; height: number } => {
    const k = spatialBinningOf(pipeline.runParams()?.params ?? {});
    const [width, height] = binnedSize(i.width, i.height, k);
    return { width, height };
  };
  // Live QC: peak SNR on the current session so far, the Extract definition on
  // Discover's traces (live-qc.ts). The statistics function (and with it the
  // main thread's wasm module) is loaded at the run's first QC snapshot, not
  // before: a run without QC never loads it.
  let liveQcFor: RunParams | null = null;
  createEffect(
    on([() => pipeline.runParams(), () => cells.qc() !== null], ([run, hasQc]) => {
      if (run !== liveQcFor) {
        cells.setLiveQc(null);
        liveQcFor = null;
      }
      if (!run || !hasQc || liveQcFor === run) return;
      liveQcFor = run;
      void loadSpanStats(run.json)
        .then((backend) => {
          if (pipeline.runParams() !== run) return;
          cells.setLiveQc({
            backend,
            sessionAt: (frame) => {
              const info = store.info();
              const span = info?.sessions?.[sessionOfFrame(info, frame)];
              const fps = effectiveFps(run.params.time.fps_override, span?.fps ?? info?.fps);
              return { start: span?.startFrame ?? 0, fps: fps?.fps ?? run.engine.fps };
            },
          });
        })
        .catch((err: unknown) => console.warn('Live QC unavailable:', err));
    }),
  );
  // Extract's QC: the trace statistics recomputed on the extracted traces
  // (extract-qc.ts). Discover's last snapshot supplies the other metrics.
  let qcBase: QcSnapshot | null = null;
  // Extract's QC of the latest Extract result: until it lands the verdicts are provisional (qc-view.ts
  // `qcBasis`) and the manual export waits (`exportQcGate`). Keyed by the result object, so a new
  // session's result starts provisional again.
  const [extractQcRun, setExtractQcRun] = createSignal<ExtractQcRun | null>(null);
  async function extractQcFor(
    range: { start: number; end: number },
    fps: number,
  ): Promise<QcSnapshot | null> {
    const r = pass2.result();
    const run = pipeline.runParams();
    if (!r || !run) return null;
    const backend = await loadSpanStats(run.json);
    // The span's rate in force (the override, else its session's own), else the run's.
    const rate = fps > 0 ? fps : run.engine.fps;
    return extractQc(r.traces, r.ids, range, rate, QC_SCOPE_DEFAULT, qcBase, backend);
  }
  /** Extract's motion backend for its stage-log entry (none: Extract did not correct motion). */
  const extractMotionBackend = () => {
    const b = pass2.motionBackend();
    return b ? { motionBackend: b } : {};
  };
  // Extract: its store's status, into the stage log.
  createEffect(
    on(
      () => pass2.status(),
      (st) => {
        if (st === 'running') {
          qcBase = cells.qc();
          stageLog.begin('extract');
          logStage('extract', 'Extract started');
        } else if (st === 'done') {
          const r = pass2.result();
          stageLog.end('extract', 'done', {
            frames: r?.frames ?? 0,
            cells: r?.cells ?? 0,
            libraryVersion: r?.version ?? 0,
            ...(r?.source === 'factors'
              ? {
                  source: 'factors' as const,
                  factors: r.factors,
                  ...(r.extractor ? { extractor: r.extractor } : {}),
                }
              : {}),
            ...(r?.source === 'file'
              ? { source: 'file' as const, sourceReason: r.sourceReason }
              : {}),
            ...extractMotionBackend(),
          });
          logStage('extract', 'Extract done');
          const result = r;
          if (result) {
            setExtractQcRun({ of: result, state: 'pending' });
            void extractQcFor({ start: 0, end: result.frames }, runFps() ?? 0)
              .then((snap) => {
                if (pass2.result() !== result) return;
                if (snap) cells.replaceQc(snap);
                setExtractQcRun({ of: result, state: snap ? 'landed' : 'none' });
              })
              .catch((err: unknown) => {
                if (pass2.result() !== result) return;
                setExtractQcRun({ of: result, state: 'failed', error: errMsg(err) });
                runHistory.log({
                  frame: result.frames,
                  kind: 'warning',
                  detail: `Extract's QC failed: ${errMsg(err)}`,
                });
              });
          }
        } else if (st === 'error' || st === 'cancelled') {
          stageLog.end('extract', st, { frames: pass2.processed(), ...extractMotionBackend() });
          logStage('extract', `Extract ${st === 'error' ? 'stopped by an error' : 'cancelled'}`);
        }
      },
    ),
  );
  // Slow-loop warnings (the reservoir filling up) go into the run's event log.
  createEffect(
    on(
      () => cells.status()?.reservoirWarning ?? null,
      (w) => {
        if (w) runHistory.log({ frame: pipeline.processed(), kind: 'warning', detail: w });
      },
    ),
  );
  createEffect(() => {
    const f = runFps();
    if (f !== null) cells.setFps(f);
  });
  // The history opens at the recording's detected rate; its stream times follow the run's rate
  // in force (the override, when set) once the run's params resolve, before its first frame.
  createEffect(
    on(
      () => pipeline.runParams(),
      (run) => {
        if (run) runHistory.setFps(run.engine.fps);
      },
    ),
  );
  // Recording read, final library out, every window compressed: solve the
  // traces of the whole recording again from the factors, with that library.
  createEffect(() => {
    const slow = cells.status();
    const done = pipeline.status() === 'done';
    // A ?factors stream's Extract solves on the factors; the back-fill would replace the live traces.
    if (pipeline.factorRun() || pipeline.factorFileRun()) return;
    if (compress?.takeBackfill(done, slow?.final ?? false, slow?.version ?? 0)) {
      compressClient?.backfill(cells.session(), slow?.version ?? 0);
    }
  });
  // The final history review's outcome: a failure or a skip is a run warning.
  if (finalReview) {
    createEffect(() => {
      const r = finalReview.result();
      if (!r) return;
      if (r.error)
        runHistory.log({ frame: pipeline.processed(), kind: 'warning', detail: r.error });
      else
        console.info(
          `cala final history review: ${r.candidates} candidates from ${r.windows} windows ` +
            `in ${r.seconds.toFixed(1)} s over ${r.bands} workers`,
        );
    });
  }
  // A factor run: when the slow loop waits for the factors, begin the settle on them or end
  // the wait; a watchdog gives up on a compressor that stopped while the settle or Extract waits.
  if (compress) {
    const factorSettle = new FactorSettle();
    const fileChoice = new FileSettleChoice();
    const watchdog = new FactorWatchdog();
    const [tick, setTick] = createSignal(0);
    const timer = setInterval(() => setTick((n) => n + 1), 5000);
    onCleanup(() => clearInterval(timer));
    createEffect(() => {
      tick();
      const st = cells.status();
      const session = cells.session();
      const ended = pipeline.status() === 'done';
      const frames = pipeline.processed();
      const waiting = st?.lookback?.settle?.waiting === true;
      const now = performance.now();
      if (waiting || pass2.waiting() !== null) {
        watchdog.note(compress.status(), now);
        const stallState = pipeline.factorFileRun()
          ? compress.fileFactors(ended, frames)
          : compress.factors(ended, frames);
        if (watchdog.stalled(now) && stallState === 'compressing') {
          compress.fail(FACTOR_STALL_TEXT);
          runHistory.log({ frame: frames, kind: 'warning', detail: FACTOR_STALL_TEXT });
        }
      } else watchdog.reset();
      const i = store.info();
      // The final history review first: the settle waits for its cells (or its time limit).
      const reviewing =
        finalReview?.gate(session, waiting, st?.final === true, () => {
          const info = compress.factorInfo();
          const params = pipeline.runParams()?.json;
          if (!info || !i || !params || info.windows.length === 0 || !runReviews(params))
            return null;
          // A periodic review still running stops: the final review covers the same history.
          periodic?.stop(session);
          return {
            session,
            folder: info.folder,
            names: recentWindows(info.windows, historyFrames(params)).map(factorName),
            ...runFrame(i),
            params,
            library: cells.libraryBytes() ?? null,
            bands: finalBands(cores),
          };
        }) ?? false;
      const settleWaiting = waiting && !reviewing;
      const state = compress.factors(ended, frames);
      const a = factorSettle.act({
        session,
        factorRun: pipeline.factorRun(),
        waiting: settleWaiting,
        final: st?.final === true,
        state,
        reason: factorsBlocked(state, compress.status(), compress.error()),
        info: compress.factorInfo(),
        width: i?.width ?? 0,
        height: i?.height ?? 0,
      });
      if (a.kind === 'begin') {
        lookbackClient.beginFactors?.(a.session, a.factors, pipeline.runParams()?.json);
        // With the factors' windows: the window engine's plan is taken from them.
        slow.factorsReady(a.session, a.frames, a.factors);
      } else if (a.kind === 'fail') slow.factorsFailed(a.session, a.reason);
      else if (a.kind === 'release') lookbackClient.reset(a.session);
      const fileState = compress.fileFactors(ended, frames);
      const f = fileChoice.act({
        session,
        factorFile: pipeline.factorFileRun(),
        waiting: settleWaiting,
        state: fileState,
        reason: compress.fileBlocked(ended, frames),
        info: compress.factorInfo(),
        behind: compress.behind(frames),
        window: pipeline.runParams()?.engine.factors.window_frames ?? 0,
        msPerFrame: compress.status()?.msPerFrame ?? 0,
        workers: pipeline.runPool()?.after ?? 1,
        // A GPU run is never more than a window and its slack behind: wait for its last window.
        wait: flags.fwait || pipeline.gpuFactorRun(),
        width: i?.width ?? 0,
        height: i?.height ?? 0,
      });
      if (f.kind === 'factors') {
        slow.factorsReady(f.session, f.frames, f.factors);
        // The Final settle on the factors runs on the settle pool too, at Max as well (after
        // `factorsReady`, so the slow worker switches the joining workers to the factors).
        pipeline.startFactorPool(f.session, f.factors);
      }
      // The final library is out: the pool started for the Final settle ends before Extract.
      if (st?.final === true) pipeline.endFactorPool(session);
      else if (f.kind === 'file') {
        slow.factorsFailed(f.session, f.reason);
        // No stage reads the factors now: free the CPU and the disk for the file's settle and Extract.
        compressClient?.stop(f.session);
        compress.fail(STOPPED_TEXT);
        runHistory.log({
          frame: frames,
          kind: 'warning',
          detail: `Final settle re-reads the file: ${f.reason}`,
        });
      }
    });
  }
  // `?debug`: expose the stores for measurement scripts (timing, lag, library events).
  let discoverEnd: {
    session: number;
    library: Pick<
      LibraryView,
      'version' | 'frame' | 'width' | 'height' | 'ids' | 'starts' | 'pixels' | 'values'
    >;
  } | null = null;
  if (flags.debug) {
    (globalThis as { __cala?: unknown }).__cala = {
      cells,
      /** The ambient-life hub (the activity ribbon's columns, the heartbeat). */
      soul: soul(),
      pipeline,
      pass2,
      stageLog,
      runHistory,
      historyUi,
      compress,
      review,
      /** The final history review (null: the review is off): its state and outcome. */
      finalReview: finalReview ?? null,
      reviewed: reviewedLog,
      /** Look-back counters of the current run (null: off), and the setting. */
      lookback: () => cells.status()?.lookback ?? null,
      lookbackOn: () => pipeline.lookbackRun(),
      /**
       * A look-back run's library at the end of Discover's frames, before the
       * Final settle (null: not there yet), and how far the Final settle moved it
       * against the final library's split-half noise (null until final).
       */
      discoverEnd: () => discoverEnd,
      endSettleChange: () => {
        const st = cells.status();
        const lib = cells.library();
        if (!discoverEnd || !st?.final || !lib || !st.footprintNoise) return null;
        return settleChange(
          unitFootprints(discoverEnd.library),
          unitFootprints(lib),
          noiseMap(st.footprintNoise),
        );
      },
    };
    // The library Discover ended with: the one in hand when settling starts
    // (the slow worker publishes it just before that status).
    createEffect(() => {
      if (cells.status()?.lookback?.settling !== true) return;
      const session = cells.session();
      if (discoverEnd?.session === session) return;
      const lib = untrack(() => cells.library());
      if (!lib) return;
      discoverEnd = {
        session,
        library: {
          version: lib.version,
          frame: lib.frame,
          width: lib.width,
          height: lib.height,
          ids: lib.ids.slice(),
          starts: lib.starts.slice(),
          pixels: lib.pixels.slice(),
          values: lib.values.slice(),
        },
      };
    });
  }

  // ---- Data donation (docs/data-donation.md): only with a donation backend ----
  const donation = donationEnabled ? createDonationStore() : null;
  // Follow the donation sign-in from the start (its own project, if configured),
  // so a sign-in completed in another tab shows up here.
  if (donation) initDonationAuth();
  /** The open recording's files, for a donation (null: live, or nothing open). */
  const [donationSource, setDonationSource] = createSignal<DonationSource | null>(null);
  /** True while the open recording is read from a web host (`UrlFile`s), not local files. */
  const [streamed, setStreamed] = createSignal(false);
  const isStreamed = (entries: readonly { file: unknown }[]) =>
    entries.some((e) => e.file instanceof UrlFile);
  /** Download rate of a streamed recording, MB/s (1e6 bytes); null when not measured. */
  const [netMBps, setNetMBps] = createSignal<number | null>(null);
  createEffect(() => {
    if (!streamed()) {
      setNetMBps(null);
      return;
    }
    const meter = startTrafficMeter();
    // Twice a second: live figures update at most at 2 Hz.
    const timer = setInterval(() => {
      const r = meter.bytesPerSecond();
      setNetMBps(r === null ? null : r / 1e6);
    }, 500);
    onCleanup(() => {
      clearInterval(timer);
      meter.stop();
    });
  });

  /** The session whose recording is open on its own (null: none, a Joint run's, or a stream). */
  let openCandidate: SessionCandidate | null = null;
  /** After an open for a run: rejects with the store's cause when no recording is open. */
  function openedOrThrow(): void {
    if (!store.info()) throw new Error(store.error() ?? 'The recording could not be opened.');
  }

  // Opening a session loads its recording (a run's session, from Run on the setup page). The
  // previous recording's Extract result, stage log, run history and export mark are dropped, so
  // nothing of it shows or exports under the new label.
  async function openRecording(candidate: SessionCandidate, label: string) {
    pipeline.stop();
    pass2.clear();
    stageLog.reset();
    clearResultExported();
    openCandidate = null;
    await store.openFiles(candidate.entries, label);
    const info = store.info();
    if (info) {
      openCandidate = candidate;
      runHistory.reset({
        fps: info.fps ?? 0,
        live: false,
        frameCount: info.frameCount,
        workers: 0,
      });
    }
    setDonationSource(info ? { entries: candidate.entries } : null);
    setStreamed(info !== null && isStreamed(candidate.entries));
  }

  // ---- Runs of plan steps (docs/stages.md, "Sessions") ----
  /** The start screen, or the setup page (`ProjectView`) of the open project. */
  const [screen, setScreen] = createSignal<'open' | 'project'>('open');
  const version = import.meta.env.VITE_APP_VERSION || 'dev';
  // ---- Run record (docs/run-record.md): how this run was made, saved with every result ----
  const runTrace = new RunTrace();
  pipeline.onPaceChange((fps, frame, source) => runTrace.noteTargetSpeed(fps, frame, source));
  pipeline.onCapChange((cap, frame, source) => runTrace.noteCap(cap, frame, source));
  pipeline.onPoolStart((workers, frame, forFinal) =>
    runTrace.notePoolStart(workers, frame, forFinal),
  );
  pipeline.onWorkSample((sample) => runTrace.noteSample(sample));
  // A curve that takes over mid-run replaces the one noted at the start.
  pipeline.onCurveArmed((curve) => runTrace.noteCurve(curve));
  // Auto's budget and decisions are kept in the trace, so changing Speed after the run does not lose them.
  pipeline.onAutoChange((a) => runTrace.noteAuto(a));
  // The Discover visit rate's summary (floor, target, cap, achieved, time held).
  pipeline.onVisitRate((s) => runTrace.noteVisitRate(s));
  // A Discover start begins a new run: the target speed in force is its first entry.
  createEffect(
    on(
      () => pipeline.status() === 'starting',
      (starting) => {
        if (!starting) return;
        runTrace.reset();
        // What is applied: a live stream is not paced by a target, and has no settle.
        runTrace.noteTargetSpeed(pipeline.targetNow(), 0, 'run start');
        runTrace.noteCap(pipeline.capNow(), 0, 'run start');
        // The curve armed at the start (before this reset) is the run's.
        runTrace.noteCurve(pipeline.curveNow());
        runTrace.noteAuto(pipeline.autoNow());
      },
    ),
  );
  // The final settle's wall times (the counts come from the slow status at export).
  createEffect(() => {
    const lb = cells.status()?.lookback;
    if (lb) runTrace.noteSettle({ running: lb.settling, done: lb.settle?.done === true });
  });
  void primeRunRecordContext();
  const runRecordSources: RunRecordSources = {
    appVersion: version,
    // Build-time defines (`vite.config.ts`); undefined under tools that do not set them.
    commit: typeof __CALA_COMMIT__ === 'string' && __CALA_COMMIT__ ? __CALA_COMMIT__ : null,
    gitDirty: typeof __CALA_GIT_DIRTY__ === 'boolean' ? __CALA_GIT_DIRTY__ : null,
    engineVersion:
      typeof __CALA_ENGINE_VERSION__ === 'string' && __CALA_ENGINE_VERSION__
        ? __CALA_ENGINE_VERSION__
        : null,
    search: window.location.search,
    trace: runTrace,
    pipeline: {
      flatEnabled: pipeline.flatEnabled,
      discover: pipeline.discover,
      residual: pipeline.residual,
      lookback: pipeline.lookback,
      lookbackRun: pipeline.lookbackRun,
      repeatableRun: pipeline.repeatableRun,
      repeatableLost: pipeline.repeatableLost,
      bgSettleOn: pipeline.bgSettleOn,
      bgSettleCeiling: pipeline.bgSettleCeiling,
      bgSettleYield: pipeline.bgSettleYield,
      bgSettleNeedFirst: pipeline.bgSettleNeedFirst,
      finalSettleLevel: pipeline.runFinalSettleLevel,
      paceFps: pipeline.paceFps,
      smoothPlayback: pipeline.smoothPlayback,
      motionBackend: pipeline.motionBackend,
      motionChoice: () => client.motionChoice?.() ?? null,
      flatField: () => {
        const f = pipeline.flatField();
        return { reused: f.reused, keySource: f.key?.source ?? null };
      },
    },
    slowStatus: () => cells.status(),
    stageRuns: () => stageLog.runs(),
    info: () => store.info(),
    label: () => store.label(),
    fileSizes: () => {
      const from = store.source();
      const entries = from !== null && 'entries' in from ? from.entries : [];
      return new Map(entries.map((e) => [e.file.name, e.file.size] as const));
    },
    sessionFiles: () => {
      const from = store.source();
      return from !== null && 'sessions' in from
        ? from.sessions.map((s) => s.entries.map((e) => ({ name: e.file.name, size: e.file.size })))
        : [];
    },
    lookbackPoolSize: () => lbPool,
    visitWorkers: () => slow.visitWorkers,
    // The engine values among them come from the run's resolved params.
    tunables: () => {
      const e = pipeline.runParams()?.engine;
      return {
        settle: { ...SETTLE, maxFrames: e?.settle.final_max_frames ?? null },
        csettle: BG_SETTLE,
        governor: GOVERNOR,
        lookback: {
          ...LOOKBACK,
          jointUpdate: e?.slow_loop.joint_update ?? null,
          jointSign: e?.slow_loop.joint_sign_rule ?? null,
          mergeGuardMinSep: e ? (e.slow_loop.merge_guard_min_sep ?? Infinity) : null,
          rate: e?.lookback.rate ?? null,
          maxFrames: e?.lookback.max_frames ?? null,
        },
        pacer: { PACE_BATCH, PACE_SLACK },
        floor: { FLOOR, TRACKER },
        factorStorage: { FACTOR_BYTES_PER_PIXEL_FRAME, FACTOR_QUOTA_SHARE },
        // The engine's hot-pixel detector (`crates/cala/src/preprocess/hot_pixels.rs`):
        // the 5x5-median test bounded by the point-spread σ in `record.params.psf_sigma`.
        hotPixels: { test: 'psf-bounded' },
      };
    },
    params: () => pipeline.runParams(),
    request: () => pipeline.runRequest(),
  };
  const runRecord = (extras?: RunRecordExtras) => gatherRunRecord(runRecordSources, extras);
  // A Discover-only run of a recording (`stages.extract` off): it writes Discover's traces.
  const discoverOnly = (): boolean => {
    const i = store.info();
    return i !== null && i.live === undefined && !pipeline.extractRun();
  };
  // Discover's traces once its run has ended: what a live run writes when it has no Extract,
  // and what a Discover-only run writes.
  const liveResult = createLiveResult(
    pipeline,
    cells,
    () => store.info()?.live !== undefined || discoverOnly(),
  );
  const liveState = (): LiveResultState | null => {
    if (!store.info()?.live && !discoverOnly()) return null;
    if (liveResult.result()) return 'ready';
    if (liveResult.error()) return 'failed';
    const ended = pipeline.status() === 'done' && (cells.status()?.final ?? true);
    return ended && (cells.library()?.ids.length ?? 0) === 0 ? 'empty' : 'waiting';
  };
  // Which QC the verdicts are: provisional until Extract's QC lands (and for good if it fails); a run
  // with no Extract (Discover-only, live) is final at its end, from Discover's traces. Exports write it.
  createEffect(() => {
    const noExtract = store.info()?.live !== undefined || discoverOnly();
    const ended = pipeline.status() === 'done' && (cells.status()?.final ?? true);
    cells.setQcBasis(
      qcBasis({
        extractQcLanded: extractQcLanded(extractQcRun(), pass2.result()),
        extractExpected: !noExtract,
        ended,
      }),
    );
    cells.setQcError(extractQcError(extractQcRun(), pass2.result()));
  });
  const multiRun = createMultiRun({
    // A seeded or Apply run links to its source; an Apply run's results keep the source's ids.
    links: () => {
      const s = pipeline.seedRun();
      if (!s) return { links: [], idSpace: null, kept: null };
      const report = cells.seedReport();
      const link = report
        ? seedLink(s.origin, s.request.select, report)
        : plannedSeedLink(s.origin, s.request, s.wire);
      return {
        links: [link],
        idSpace: s.request.apply ? s.origin.idSpace : null,
        kept: report && !report.apply ? report.keptIds : null,
      };
    },
    runRecord: (kind, _session, qcBasis) =>
      runRecord({ mode: kind, extractAfterDiscover: !discoverOnly(), qcBasis }),
    liveResult: liveState,
    liveError: () => liveResult.error(),
    discoverOnly,
    async openJoint(sessions) {
      pipeline.stop();
      openCandidate = null;
      const n = sessions.length;
      const inputs = sessions.map((s) => toSessionInput(s.candidate));
      await store.openSessions(
        inputs,
        `${sessions[0].candidate.name} + ${n - 1} more (${n} sessions)`,
      );
      setDonationSource(store.info() ? { sessions: inputs } : null);
      setStreamed(store.info() !== null && sessions.some((s) => isStreamed(s.candidate.entries)));
      openedOrThrow();
      void pipeline.start();
    },
    async openOne(session, index) {
      if (session.live) {
        await connectLive(session.live);
        return;
      }
      const n = multiRun.plan()?.sessions.length ?? 1;
      // The recording a one-session project shows before its Run is already open.
      if (openCandidate === session.candidate && store.info()) pipeline.stop();
      else
        await openRecording(
          session.candidate,
          n === 1
            ? (project.opened()?.rootName ?? session.candidate.name)
            : `Session ${index + 1} of ${n}: ${session.candidate.name}`,
        );
      openedOrThrow();
      void pipeline.start();
    },
    stages: () => ({
      discover: discoverActivity(),
      extract: pass2.status(),
      availability: availability(),
      runs: stageLog.runs(),
      errors: { discover: pipeline.error(), extract: pass2.error() },
    }),
    runExtract: () => void pass2.run(),
    sessionQc: async (range, fps) => {
      // A Discover-only run has no Extract: its export carries Discover's QC at its end.
      const qc = discoverOnly() ? cells.qc() : await extractQcFor(range, fps);
      return qc ? { qc, basis: discoverOnly() ? 'discover' : 'extract' } : null;
    },
    boundaryFlags: () => pipeline.boundaryFlags(),
    exportInput: (): ExportInput | null => {
      const i = store.info();
      // A Discover-only run writes Discover's traces, never an Extract result left from before.
      const only = discoverOnly();
      const r = only
        ? liveResult.result()
        : (pass2.result() ?? (i?.live ? liveResult.result() : null));
      if (!r || !i) return null;
      return {
        label: store.label(),
        ...runFrame(i),
        spatialBinning: {
          factor: spatialBinningOf(pipeline.runParams()?.params ?? {}),
          recordedWidth: i.width,
          recordedHeight: i.height,
        },
        fps: runFps() ?? 0,
        frameTimesMs: i.frameTimesMs,
        umPerPixel: pixelScaleOf(pipeline.runParams()?.engine.cell_diameter),
        result: r,
        run: pipeline.record().snapshot(),
        flatField: pipeline.record().flatFieldApplied,
        flatFieldMap: pipeline.flatFieldMap(),
        bitDepth: i.bitDepth,
        stages: stageLog.runs(),
        qc: cells.qc(),
        qcBasis: cells.qcBasis(),
        firstSeen: cells.firstSeen,
        history: {
          bins: runHistory.history().toExport(),
          eventsJson: runHistory.events().toJSON(),
        },
        version,
        // A recording's factor run: what its settle and Extract read (as the Export menu's).
        ...(only
          ? { notes: [DISCOVER_ONLY_EXPORT_NOTE] }
          : !i.live && fileFactorNotes(stageLog.runs()).length
            ? { notes: fileFactorNotes(stageLog.runs()) }
            : {}),
      };
    },
    info: () => store.info(),
    fpsOverride: () => pipeline.runParams()?.params.time.fps_override ?? null,
    version,
  });
  // The run whose factors the compress worker holds (until the next run's start), for the
  // factors inspector of a saved result: noted at each compress status.
  let heldFactors: { run: string; streams: string[]; source: LookbackSource | null } | null = null;
  if (compress)
    createEffect(() => {
      const s = compress.status();
      untrack(() => {
        const plan = multiRun.plan();
        const id = multiRun.runFile()?.run.id;
        if (!s || !plan || !id) {
          if (!s) heldFactors = null;
          return;
        }
        const streams =
          plan.kind === 'joint'
            ? plan.sessions.map((x) => x.stream)
            : [plan.sessions[multiRun.current()]?.stream ?? ''];
        // The run's files, as they were open during it (the replay frames re-read them).
        const same =
          heldFactors?.run === id && heldFactors.streams.join('\n') === streams.join('\n');
        heldFactors = { run: id, streams, source: same ? heldFactors!.source : store.source() };
      });
    });
  /** Why `r`'s factors are not shown yet: the compressor is still writing them (`FACTORS_WRITING`). */
  const FACTORS_WRITING = 'The factors are still being written.';
  /** The factors of `r`'s run when this page still holds them, else why not. */
  async function resultFactors(r: ProjectResult): Promise<ResultFactors> {
    const info = compress?.factorInfo() ?? null;
    const why =
      factorsUnavailable({
        compressing: !!compress,
        held: heldFactors,
        result: { run: r.run, session: r.session },
        windows: info?.windows.length ?? 0,
      }) ?? (compress?.status()?.final ? null : FACTORS_WRITING);
    if (why || !info) return { unavailable: why ?? 'This run kept no factors.' };
    await initCalaWasm();
    const run = pipeline.replayInputs();
    const replay: ReplayInputs | null = run
      ? { ...run, source: heldFactors?.source ?? null }
      : null;
    return {
      source: new FactorSource(info, factorFiles(info.folder), (b) => FactorWindow.fromBytes(b)),
      replay,
    };
  }
  // Anonymous usage analytics (docs/analytics.md): aggregate events only.
  setupAnalyticsEffects({
    stageRuns: () => stageLog.runs(),
    info: () => store.info(),
    plan: () => multiRun.plan(),
    project: () => project.summary(),
    throughput: (stage) => (stage === 'discover' ? pipeline.fps() : pass2.fps()),
    stageError: (stage) => (stage === 'discover' ? pipeline.error() : pass2.error()),
    boundaryFlags: () => pipeline.boundaryFlags(),
    runEnded: () => multiRun.finished() || multiRun.stopped() !== null,
    sessionsWritten: () => multiRun.records().filter((r) => r.status === 'written').length,
  });
  // ---- Animal projects (docs/projects.md) ----
  const recentStore = createIndexedDbRecentStore();
  const [recent, setRecent] = createSignal<RecentProject[]>([]);
  const loadRecent = () => void recentStore.list().then(setRecent);
  loadRecent();
  const project = createProjectStore({
    probe: (s, onProgress) =>
      client.probe
        ? client.probe(s, onProgress)
        : Promise.reject(new Error('Sessions cannot be read here.')),
    multiRun,
    recent: recentStore,
    drafts: createIdbDraftStore(),
    runCopies: createOpfsRunCopyStore(),
    setBase: (layers) => pipeline.params.setBase(layers),
    version,
  });
  // ---- View results (docs/projects.md): a saved export, read-only ----
  const [viewing, setViewing] = createSignal<{
    result: LoadedResult;
    origin: ResultOrigin;
    /** The export file, to load its settings back for another run. */
    file: File;
  } | null>(null);
  /** The viewed result's run factors, for "Show factors": they may arrive after it opens (`viewResult`). */
  const [viewFactors, setViewFactors] = createSignal<ResultFactors | undefined>(undefined);
  const [viewState, setViewState] = createSignal<{ busy: boolean; error: string | null }>({
    busy: false,
    error: null,
  });
  async function viewResult(r: ProjectResult): Promise<void> {
    setViewState({ busy: true, error: null });
    try {
      const file = await project.resultFile(r);
      const result = await openResult(file, r.session);
      const factors = await resultFactors(r);
      const shown = {
        result,
        file,
        origin: {
          session: r.session,
          run: r.run,
          path: `${project.location().label}/${r.export_path}`,
          created: r.created,
        },
      };
      // An open view gives its factors up before the next one mounts (each view disposes its own).
      setViewFactors(undefined);
      setViewing(shown);
      setViewFactors(factors);
      setViewState({ busy: false, error: null });
      // Extract does not wait for the compressor (it reads the file), so a result can open before
      // its run's last window is written: the inspector turns on once the compressor is final.
      if ('unavailable' in factors && factors.unavailable === FACTORS_WRITING && compress) {
        while (viewing() === shown && !compress.status()?.final && compress.error() === null)
          await compress.changed();
        if (viewing() === shown) {
          const later = await resultFactors(r);
          if (viewing() === shown) setViewFactors(later);
        }
      }
    } catch (err) {
      setViewState({
        busy: false,
        error: `This result could not be opened: ${errMsg(err)}`,
      });
    }
  }

  /**
   * What leaving the run page could lose: Discover (incl. a paused one and its Final settle),
   * Extract or a plan step in progress; a run's result, from its start, until it is exported or
   * written into the project; an export being written. Holds only while the run page is open
   * (`store.info()`): leaving it closes the recording, so the setup page never asks.
   */
  const runAtRisk = (): boolean => {
    if (!store.info()) return false;
    const st = pipeline.status();
    if (st === 'starting' || st === 'running' || st === 'paused') return true;
    if (pass2.status() === 'running' || project.planState().kind === 'running') return true;
    if (exportInProgress()) return true;
    return resultAtRisk({
      started: st !== 'idle',
      exported: resultExported(),
      written: multiRun.records().some((r) => r.status === 'written'),
    });
  };
  useLeaveGuard(runAtRisk);

  /**
   * From the run page back to the setup page (a running plan stops), after asking while the run
   * is going or its result is unsaved. The settings stay as they were, so a changed run starts
   * from them.
   */
  function backToProject(): void {
    if (!confirmLeave()) return;
    pipeline.stop();
    multiRun.stop();
    store.close();
    setRunRefused(null);
    setScreen('project');
    void project.refresh().then(() => project.setupLayers());
  }

  /** Why loading a saved result's settings failed (null: it did not). */
  const [rerunError, setRerunError] = createSignal<string | null>(null);
  /** From the result viewer to the setup page with that result's settings loaded. */
  async function rerunFromResult(file: File): Promise<void> {
    const r = await readConfigFile(file);
    if (isRefusal(r)) {
      setRerunError(`${file.name}: ${r.message}`);
      return;
    }
    setRerunError(null);
    pipeline.params.load(r);
    setViewing(null);
    void project.refresh().then(() => project.setupLayers());
  }

  // A run writes its run file before its first frame.
  pipeline.setBeforeFrames(() => multiRun.beforeFrames());
  /** The run file a manual export carries: the run's own (null: no run has started). */
  const exportRunFile = (): RunFile | null => multiRun.runFile();

  /**
   * Open what was picked (`docs/projects.md`): the project's files are read or made in memory and
   * the setup page shows its sessions (one or many) and the settings. Nothing is opened or run
   * until Run.
   */
  async function openProject(o: ProjectOpen): Promise<void> {
    leaveRun();
    store.close();
    setScreen('project');
    await project.open(o);
    loadRecent();
  }

  /** The sheet's Save as project defaults / This session only (DESIGN §3.5). */
  const projectParams = {
    canSave: () => project.project() !== null && !project.readOnly() && !!project.layersFor(),
    session: () => {
      const refs = project.layersFor()?.refs ?? [];
      return refs.length === 1 ? refs[0] : null;
    },
    save: (scope: 'project' | 'stream', layer: Record<string, unknown>) =>
      project.saveParams(scope, layer),
  };

  /** Why the last Run or Restart did not start a run (null: it did, or none was asked for). */
  const [runRefused, setRunRefused] = createSignal<string | null>(null);
  /** A Run was clicked and its first recording or stream is being opened. */
  const [starting, setStarting] = createSignal(false);
  /**
   * After a Run on the setup page or a Restart: the run page shows once its first recording or
   * stream is open. When it could not be opened (or its run file not written), no run is left
   * going and the setup page says why.
   */
  function afterSetupRun(): void {
    setStarting(false);
    if (store.info()) return;
    const why = multiRun.error() ?? store.error();
    if (multiRun.plan()) multiRun.stop();
    if (why && !runRefused()) setRunRefused(why);
  }
  // The Run button that opened the run page is gone with the setup page: focus moves to the title.
  createEffect(
    on(
      () => Boolean(store.info()),
      (open, was) => {
        if (open && !was) requestAnimationFrame(() => focusPageTitle());
      },
      { defer: true },
    ),
  );
  /** Start a run of `refs` through the project; when it cannot start, say why. Never rejects. */
  async function runProject(refs: string[], kind: 'joint' | 'separate' = 'separate') {
    setRunRefused(null);
    try {
      if (await project.runStreams(refs, kind)) return;
      setRunRefused(project.startRefusal());
    } catch (err) {
      setRunRefused(errMsg(err));
    }
  }
  /** The setup page's Run (one session; inside the click): the run page opens and runs. */
  function runFromSetup(): void {
    const one = project.single();
    if (!one) return;
    setStarting(true);
    void runProject([one.planned.stream]).finally(afterSetupRun);
  }
  /** The setup page's Run plan (several sessions; inside the click). */
  async function startPlanFromSetup(): Promise<boolean> {
    setRunRefused(null);
    setStarting(true);
    try {
      return await project.startPlan();
    } finally {
      afterSetupRun();
    }
  }
  /** Leave the current run (a new source is opened): an unfinished run's file says it stopped. */
  function leaveRun(): void {
    pipeline.stop();
    multiRun.stop();
    setRunRefused(null);
  }

  /**
   * Restart: Discover again from frame 0. While a run is going it is the same run; once it has
   * ended it is a new run of the same streams (Separate: the session that is open).
   */
  function restart(): void {
    const p = multiRun.plan();
    if (p && !multiRun.finished() && !multiRun.stopped()) {
      void pipeline.start();
      return;
    }
    const refs = p
      ? p.kind === 'joint'
        ? p.sessions.map((x) => x.stream)
        : [p.sessions[multiRun.current()].stream]
      : project.single()
        ? [project.single()!.planned.stream]
        : [];
    if (refs.length > 0)
      void runProject(refs, p?.kind === 'joint' ? 'joint' : 'separate').finally(afterSetupRun);
  }

  // Joint: each session boundary goes into the run's event log as Discover reaches it.
  const loggedBoundaries = new Set<number>();
  createEffect(
    on(
      () => pipeline.status(),
      (st) => {
        if (st === 'starting') loggedBoundaries.clear();
      },
    ),
  );
  createEffect(() => {
    const info = store.info();
    const spans = info?.sessions;
    if (!info || !spans || spans.length < 2) return;
    const done = pipeline.processed();
    for (const span of spans.slice(1)) {
      if (done < span.startFrame || loggedBoundaries.has(span.index)) continue;
      loggedBoundaries.add(span.index);
      runHistory.log({
        frame: span.startFrame,
        kind: 'session',
        to: span.index,
        detail: `Session ${span.index + 1}: ${span.name}`,
        replay: false,
      });
    }
  });
  if (flags.debug) {
    Object.assign((globalThis as { __cala?: object }).__cala ?? {}, {
      multiRun,
      project,
      /** The run record of the run so far (a JSON object). */
      runRecord: () => runRecord(),
      /**
       * Re-apply the settings of a saved run record (an object, or its JSON text) before the next
       * Discover start; returns what was applied (null: not a run record).
       */
      applyRunRecord: (rec: unknown) => {
        const a = settingsFromRecord(typeof rec === 'string' ? JSON.parse(rec) : rec);
        if (!a) return null;
        if (a.flatField !== undefined) pipeline.setFlatEnabled(a.flatField);
        if (a.discover !== undefined) pipeline.setDiscover(a.discover);
        if (a.lookback !== undefined) pipeline.setLookback(a.lookback);
        if (a.bgSettleOn !== undefined) pipeline.setBgSettleOn(a.bgSettleOn);
        if (a.bgSettleCeiling !== undefined) pipeline.setBgSettleCeiling(a.bgSettleCeiling);
        if (a.bgSettleYield !== undefined) pipeline.setBgSettleYield(a.bgSettleYield);
        if (a.bgSettleNeedFirst !== undefined) pipeline.setBgSettleNeedFirst(a.bgSettleNeedFirst);
        if (a.repeatable !== undefined) pipeline.params.set('/compute/repeatable', a.repeatable);
        if (a.finalSettleLevel !== undefined) pipeline.setFinalSettleLevel(a.finalSettleLevel);
        if (a.paceFps !== undefined) pipeline.setPaceFps(a.paceFps, 'run record');
        // A Curve or Auto run replays as a curve: exactly its realised steps (the pace above is
        // only where it began).
        if (a.curve) pipeline.setSpeedCurve(a.curve, { preset: 'replay', normalize: false });
        if (a.smoothPlayback !== undefined) pipeline.setSmoothPlayback(a.smoothPlayback);
        // The pool size is fixed at page load: say so rather than run differently in silence.
        const warnings: string[] = [];
        if (a.refineUsed)
          warnings.push(
            'The record ran a Refine stage, which has been removed: look-back and the Final settle replace it, so look-back is kept on for this replay and no Refine run happens.',
          );
        if (a.capChangedDuringRun)
          warnings.push(
            'The record changed the settle cap during the run; cap changes are not replayed (the starting cap is applied).',
          );
        if (a.lookbackPoolPlanned !== undefined && a.lookbackPoolPlanned !== lbPool)
          warnings.push(
            `The record planned ${a.lookbackPoolPlanned} settle pool worker(s); this page has ${lbPool} (open it with ?debug&lbpool=${a.lookbackPoolPlanned} to match).`,
          );
        for (const w of warnings) console.warn(w);
        return warnings.length > 0 ? { ...a, warnings } : a;
      },
    });
  }
  const boundaries = () => {
    const i = store.info();
    return i ? sessionBoundaries(i) : [];
  };
  /** Connect to a live source and start Discover: its frames arrive whether or not a run reads them. */
  async function connectLive(url: string) {
    pipeline.stop();
    openCandidate = null;
    setDonationSource(null);
    setStreamed(false);
    await store.openLive(url);
    if (store.info()) void pipeline.start();
  }
  /**
   * A live stream is a one-session project with no folder; its files go into a zip at the end.
   * Connecting from the start screen opens its setup page (settings, then Run); `?live=<url>`
   * connects and runs at once.
   */
  async function openLive(url: string, runNow = false) {
    leaveRun();
    store.close();
    setScreen('project');
    await project.open({
      rootName: 'live stream',
      entries: [],
      handle: null,
      sessions: [],
      live: url,
    });
    if (!runNow) return;
    try {
      await project.runStreams(['.']);
    } catch (e) {
      setRunRefused(errMsg(e));
    }
    // Not connected (the error shows on the start screen): no run is going.
    if (!store.info()) {
      multiRun.stop();
      project.close();
      setScreen('open');
    }
  }
  const liveParam = flags.live;

  /** "Session 3/8" in a run of several sessions: the session being read (Joint: the one the frame is in). */
  const sessionLabel = (): string | null => {
    const p = multiRun.plan();
    if (!p || p.sessions.length < 2) return null;
    const n = p.sessions.length;
    if (p.kind !== 'joint') return `Session ${multiRun.current() + 1}/${n}`;
    const info = store.info();
    return `Session ${(info ? sessionOfFrame(info, pipeline.processed()) : 0) + 1}/${n}`;
  };

  /** The rail's session ribbon: each session's state in a multi-session run (null: not one). */
  const railSessions = (): { label: string; items: RailSession[] } | null => {
    const label = sessionLabel();
    const p = multiRun.plan();
    if (!label || !p) return null;
    const joint = p.kind === 'joint';
    const info = store.info();
    const now = joint
      ? info
        ? sessionOfFrame(info, pipeline.processed())
        : 0
      : multiRun.current();
    return {
      label,
      items: multiRun.records().map((r) => ({
        name: r.name,
        status: `${r.status}${r.note ? ` (${r.note})` : ''}`,
        state:
          r.status === 'written'
            ? 'done'
            : r.status === 'failed'
              ? 'error'
              : r.status === 'skipped'
                ? 'off'
                : r.index === now
                  ? 'running'
                  : r.index < now
                    ? 'done'
                    : 'waiting',
      })),
    };
  };

  /** A session's state word and badge tone in the session list. */
  const sessionBadge = (r: { status: string; index: number }, current: boolean, read: boolean) => {
    if (r.status === 'written')
      return { tone: 'neutral' as const, icon: 'check' as const, word: 'written' };
    if (r.status === 'failed')
      return { tone: 'critical' as const, icon: undefined, word: 'failed' };
    if (r.status === 'skipped')
      return { tone: 'neutral' as const, icon: undefined, word: 'skipped' };
    if (current) return { tone: 'discover' as const, icon: undefined, word: 'running' };
    // A Joint run writes every session at its end; a session Discover has read past is read.
    if (read) return { tone: 'neutral' as const, icon: 'check' as const, word: 'read' };
    return { tone: 'neutral' as const, icon: undefined, word: r.status };
  };

  /** A multi-session run's state, in the Run tab under the Run panel. */
  function SessionRunStatus() {
    return (
      <Show when={multiRun.plan()}>
        {(p) => {
          const joint = () => p().kind === 'joint';
          const nowIndex = () => {
            const info = store.info();
            return joint()
              ? info
                ? sessionOfFrame(info, pipeline.processed())
                : 0
              : multiRun.current();
          };
          const written = () => multiRun.records().filter((r) => r.status === 'written').length;
          return (
            <section class="cala-session-run" data-testid="session-run" aria-label="Sessions">
              <div class="cala-session-run__head">
                <h3 class="cala-session-run__title">Sessions</h3>
                <Badge tone="neutral">{LIBRARY_MODE_LABEL[p().kind]}</Badge>
                <span class="cala-session-run__status" data-testid="session-run-status">
                  {multiRun.statusText()}
                </span>
              </div>
              <Show when={multiRun.progressError()}>
                {(message) => (
                  <div class="error-card" role="alert" data-testid="session-run-progress-error">
                    <span>
                      The project files could not be updated; the run goes on: {message()}
                    </span>
                  </div>
                )}
              </Show>
              <MeterRow
                label="Results written"
                value={written()}
                min={0}
                max={Math.max(1, p().sessions.length)}
                display={`${written()} / ${p().sessions.length}`}
                size="sm"
                format={(v) => `${v} of ${p().sessions.length} sessions written`}
              />
              <Show when={project.running() && project.planState().kind === 'running'}>
                <MeterRow
                  label="Plan groups"
                  value={(project.planState() as { step: number }).step + 1}
                  min={0}
                  max={Math.max(1, project.running()!.length)}
                  display={`${(project.planState() as { step: number }).step + 1} / ${project.running()!.length}`}
                  size="sm"
                  testid="plan-progress"
                  format={(v) => `Plan: step ${v} of ${project.running()!.length}`}
                />
              </Show>
              <ol class="cala-session-run__list">
                <For each={multiRun.records()}>
                  {(r) => {
                    const current = () =>
                      r.status !== 'written' &&
                      r.status !== 'failed' &&
                      r.status !== 'skipped' &&
                      r.index === nowIndex() &&
                      pipeline.status() !== 'idle';
                    const badge = () =>
                      sessionBadge(
                        r,
                        current(),
                        joint() && r.status === 'pending' && r.index < nowIndex(),
                      );
                    return (
                      <li
                        class="cala-session-run__item"
                        classList={{ 'cala-session-run__current': current() }}
                        data-testid="session-run-item"
                      >
                        <span class="cala-session-run__index num">{r.index + 1}</span>
                        <span class="cala-session-run__name" title={r.name}>
                          {r.name}
                        </span>
                        <Badge tone={badge().tone} icon={badge().icon} title={r.note ?? undefined}>
                          {badge().word}
                        </Badge>
                        <Show when={r.note}>
                          <span class="cala-session-run__note">{r.note}</span>
                        </Show>
                        <Show
                          when={
                            joint() && pipeline.boundaryFlags().find((f) => f.index === r.index)
                          }
                        >
                          {(f) => <BoundaryBadge flag={f()} />}
                        </Show>
                      </li>
                    );
                  }}
                </For>
              </ol>
              <Show when={multiRun.root()}>
                {(root) => (
                  <p class="cala-session-run__root" data-testid="session-run-root">
                    Results:{' '}
                    <span class="cala-session-run__path">
                      {p().locationLabel}
                      {root()}/
                    </span>
                  </p>
                )}
              </Show>
            </section>
          );
        }}
      </Show>
    );
  }

  /**
   * One screen, no page scroll: the field of view, square-ish and as tall as
   * the window, on the left; on the right the run rail over one row of tabs
   * (Run, Cell, QC, History, Compute, Settings, details), one panel with the
   * column's height.
   * Narrow windows stack rail, image and tabs, in that order, and scroll. The
   * rail is one element in both layouts (CSS places it), so its history stays.
   */
  function Layout(lp: { info: NonNullable<ReturnType<typeof store.info>> }) {
    let main!: HTMLDivElement;
    const frame = () => runFrame(lp.info);
    const layout = createFovLayout(
      () => main,
      () => frame(),
    );
    const expanded = () => historyUi.expanded() && !layout().narrow;
    const qcState = createQcTableState();
    const fov = () => (
      <FovPanel
        source={pipelineFovSource(pipeline, lp.info.width)}
        cells={cells}
        width={frame().width}
        height={frame().height}
        fps={runFps() ?? FALLBACK_PLAYBACK_FPS}
        name={store.label()}
      />
    );
    const tabs = [
      {
        id: 'run',
        label: 'Run',
        testid: 'tab-run',
        keepMounted: true,
        content: () => (
          <>
            <RunPanel
              pipeline={pipeline}
              pass2={pass2}
              stages={stageLog}
              availability={availability()}
              cells={cells}
              live={lp.info.live !== undefined}
              liveResult={liveResult.result}
              fps={runFps() ?? 0}
              ui={historyUi}
              factorRun={pipeline.factorRun()}
              visible={tab.active() === 'run'}
            />
            <SessionRunStatus />
            {/* Donate data: a recording opened from local files (not a stream or the hosted example), with a community backend. */}
            <Show when={donation && !lp.info.live && !streamed()}>
              <DonatePanel
                donation={donation!}
                info={lp.info}
                source={donationSource()}
                label={store.label()}
                version={version}
              />
            </Show>
          </>
        ),
      },
      {
        id: 'cell',
        label: 'Cell',
        testid: 'tab-cell',
        keepMounted: true,
        content: () => (
          <SelectedCellPanel
            cells={cells}
            boundaries={boundaries()}
            boundaryFlags={pipeline.boundaryFlags()}
            displayedFrame={pipeline.displayedFrame}
            fps={runFps() ?? FALLBACK_PLAYBACK_FPS}
          />
        ),
      },
      ...detailTabs({
        store: pipeline,
        cells,
        qc: qcState,
        viewer: store,
        get info() {
          return { ...lp.info, ...frame() };
        },
        ui: historyUi,
        fov: () => (expanded() ? fov() : null),
        compute: () => (
          <Compute
            pipeline={pipeline}
            cells={cells}
            live={lp.info.live !== undefined}
            fps={runFps() ?? 0}
            cores={cores}
            compress={pipeline.compressRun() ? compress : undefined}
            review={review && runReviews(pipeline.runParams()?.json) ? review : undefined}
          />
        ),
        settings: () => (
          <SettingsTab
            pipeline={pipeline}
            cells={cells}
            info={lp.info}
            sessionMode={multiRun.plan()?.kind ?? null}
            sessions={multiRun.plan()?.sessions.length ?? 1}
            extractRunning={pass2.status() === 'running'}
            onChangeSettings={backToProject}
          />
        ),
      }),
    ];
    const ids = tabs.map((t) => t.id);
    const tab = createSideTab('run', 'run', () => ids);
    // Expanding swaps History into the large area and shows the FOV in the History tab.
    createEffect(
      on(historyUi.expanded, (x) => {
        if (x) tab.set('history');
      }),
    );
    // Picking a cell shows it in the Cell tab (not from the FOV held in the History tab).
    showPickedCell(tab, cells.selected, () => expanded() && tab.active() === 'history');
    return (
      <div
        ref={main}
        class="cala-main"
        classList={{ 'cala-main--narrow': layout().narrow }}
        style={layout().narrow ? {} : { '--cala-fov-w': `${layout().fovWidth}px` }}
      >
        <Show when={store.error() ?? runRefused()}>
          {(message) => (
            <div class="error-card cala-main__error" role="alert" data-testid="run-refused">
              <span>{message()}</span>
            </div>
          )}
        </Show>
        <SavedRuns project={project} />
        <div class="cala-main__fov">
          <Show when={expanded()} fallback={fov()}>
            <HistoryExpanded ui={historyUi} />
          </Show>
        </div>
        <div class="cala-main__rail">
          <RunRail
            pipeline={pipeline}
            pass2={pass2}
            cells={cells}
            live={lp.info.live !== undefined}
            fps={runFps() ?? 0}
            sessions={railSessions()}
            onStopSettling={() => slow.stopSettling(cells.session())}
            onRestart={restart}
            cores={cores}
            compress={pipeline.compressRun() ? compress : undefined}
            warnings={lp.info.warnings}
            export={
              <ExportMenu
                pipeline={pipeline}
                pass2={pass2}
                cells={cells}
                stages={stageLog}
                ui={historyUi}
                live={lp.info.live !== undefined}
                liveResult={liveResult.result}
                liveError={liveResult.error}
                discoverOnly={discoverOnly()}
                label={store.label()}
                width={frame().width}
                height={frame().height}
                fps={runFps() ?? 0}
                bitDepth={lp.info.bitDepth}
                runFile={exportRunFile}
                extractQc={extractQcRun}
              />
            }
          />
        </div>
        <div class="cala-main__side">
          <SideColumn tabs={tabs} active={tab.active()} onActive={tab.set} />
        </div>
      </div>
    );
  }
  if (liveParam) void openLive(liveParam, true);

  /** A saved result in the viewer (read-only), with Back to project. */
  const resultScreen = (v: { result: LoadedResult; origin: ResultOrigin; file: File }) => (
    <DashboardShell
      header={
        <CompactHeader
          title="Cala"
          version={`CaLab ${import.meta.env.VITE_APP_VERSION || 'dev'}`}
          onBrandClick={() => setViewing(null)}
          brandTitle="Back to the project's setup page (the project stays open)"
          info={
            <>
              <span class="compact-header__file">{v.result.label}</span>
              <span class="compact-header__sep">&middot;</span>
              <span>
                {v.result.width} &times; {v.result.height}
              </span>
              <span class="compact-header__sep">&middot;</span>
              <span>{v.result.frames.toLocaleString()} frames</span>
              <span class="compact-header__sep">&middot;</span>
              <span data-testid="result-badge">saved result, read-only</span>
            </>
          }
          actions={
            <>
              <button
                class="btn-secondary btn-small"
                data-testid="rerun-from-result"
                title="Back to the setup page with the settings this run asked for loaded, to change them and run again"
                onClick={() => void rerunFromResult(v.file)}
              >
                Run again with these settings
              </button>
              <button
                class="btn-secondary btn-small"
                data-testid="back-to-project"
                title="Back to the setup page: the project's sessions, settings and results"
                onClick={() => {
                  setRerunError(null);
                  setViewing(null);
                  void project.refresh();
                }}
              >
                Back to setup
              </button>
              <ThemeMenu />
              <FeedbackMenu appId={__APP_ID__} />
              <CommunityAuthMenu />
            </>
          }
        />
      }
    >
      <Show when={rerunError()}>
        {(m) => (
          <div class="error-card" role="alert" data-testid="rerun-error">
            <span>{m()}</span>
          </div>
        )}
      </Show>
      <ResultView result={v.result} origin={v.origin} factors={viewFactors()} />
    </DashboardShell>
  );

  return (
    <Show when={viewing()} keyed fallback={mainScreen()}>
      {(v) => resultScreen(v)}
    </Show>
  );

  function mainScreen() {
    return (
      <Show
        when={store.info()}
        fallback={
          <Show
            when={screen() === 'project'}
            fallback={
              <>
                <OpenFolder
                  onProject={(o) => void openProject(o)}
                  exampleUrl={configuredExampleUrl()}
                  onAnimals={(handles) =>
                    void (async () => {
                      for (const h of handles)
                        await rememberProject(recentStore, h, null, new Date());
                      loadRecent();
                    })()
                  }
                  recent={supportsDirectoryPicker() ? recent() : []}
                  onForget={(r) => void recentStore.remove(r.id).then(loadRecent)}
                  loading={store.loading() || project.loading()}
                  error={store.error() ?? project.error()}
                  onOpenLive={(url) => void openLive(url)}
                  liveUrl={liveParam ?? undefined}
                />
                <Show when={donation && screen() === 'open'}>
                  <>
                    <MyDonationsEntry donation={donation!} />
                    <BrowseDonationsEntry />
                  </>
                </Show>
              </>
            }
          >
            <>
              <Show when={viewState().busy || viewState().error}>
                <div
                  class={viewState().error ? 'error-card' : 'cala-muted'}
                  role={viewState().error ? 'alert' : 'status'}
                  data-testid="view-status"
                >
                  {viewState().error ?? 'Opening the result...'}
                </div>
              </Show>
              <ProjectView
                project={project}
                pipeline={pipeline}
                cells={cells}
                projectParams={projectParams}
                onRun={runFromSetup}
                onStartPlan={startPlanFromSetup}
                starting={starting()}
                runError={runRefused()}
                onView={(r) => void viewResult(r)}
                seeds={seedPicker}
                onClose={() => {
                  setViewState({ busy: false, error: null });
                  setRunRefused(null);
                  store.close();
                  project.close();
                  setScreen('open');
                  loadRecent();
                }}
              />
            </>
          </Show>
        }
      >
        {(info) => (
          <DashboardShell
            header={
              <CompactHeader
                title="Cala"
                version={`CaLab ${import.meta.env.VITE_APP_VERSION || 'dev'}`}
                onBrandClick={backToProject}
                brandTitle="Back to the project's setup page (the project and its settings stay; a running run stops)"
                info={
                  <>
                    <span class="compact-header__file">{store.label()}</span>
                    <span class="compact-header__sep">&middot;</span>
                    <span>
                      {info().width} &times; {info().height}
                    </span>
                    <span class="compact-header__sep">&middot;</span>
                    <span>
                      {info().live ? 'live' : `${info().frameCount.toLocaleString()} frames`}
                    </span>
                  </>
                }
                actions={
                  <>
                    <Show when={streamed()}>
                      <span class="cala-streamed" data-testid="streamed-note">
                        Streamed from the web &middot;{' '}
                        <span class="cala-streamed__rate" data-testid="streamed-rate">
                          <Show when={netMBps()} fallback={<span class="cala-muted">–</span>}>
                            {(v) => <>{formatMB(v())} MB/s</>}
                          </Show>
                        </span>
                        <HelpTip
                          label="About streaming"
                          testid="streamed-help"
                          popClass="cala-streamed__help"
                        >
                          <p>
                            This recording is downloaded from a server while it runs, so it runs
                            slower than files on your computer. How much slower depends on your
                            connection and where you are.
                          </p>
                          <p>
                            The rate is the download speed over the last 3 s. One frame is{' '}
                            {((info().width * info().height) / 1e6).toFixed(2)} MB, so each MB/s
                            feeds about {Math.round(1e6 / (info().width * info().height))} frames
                            per second; Extract reads the recording again, and so does the Final
                            settle unless the run kept its factors.
                          </p>
                        </HelpTip>
                      </span>
                    </Show>
                    <Show when={project.opened()}>
                      <button
                        class="btn-secondary btn-small"
                        data-testid="back-to-project"
                        title="The setup page: the project's sessions, settings and results (a running run stops)"
                        onClick={backToProject}
                      >
                        Back to setup
                      </button>
                    </Show>
                    <button
                      class="btn-secondary btn-small"
                      onClick={() => {
                        if (!confirmLeave()) return;
                        pipeline.stop();
                        multiRun.stop();
                        project.close();
                        setScreen('open');
                        store.close();
                      }}
                    >
                      {info().live ? 'Open another source' : 'Open another folder'}
                    </button>
                    <ThemeMenu />
                    <FeedbackMenu appId={__APP_ID__} />
                    <CommunityAuthMenu />
                  </>
                }
              />
            }
          >
            <Layout info={info()} />
          </DashboardShell>
        )}
      </Show>
    );
  }
};

export default App;
