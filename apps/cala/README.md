# Cala

A streaming, in-browser pipeline from raw 1-photon Miniscope video to per-cell
footprints and traces (Rust compiled to WebAssembly, with WebGPU motion correction where available). So far it
reads Miniscope AVI folders, plays them back, and runs preprocessing and
motion correction, cell discovery, demixed trace extraction, and online quality control live on the opened recording. The app is a beta (`calab.status`),
listed on the landing page and built at `/CaLab/Cala/`. For using it, see the [user guide](USER_GUIDE.md).

```sh
npm run dev cala          # Vite dev server (builds crates/*/pkg first if needed)
npm test -w apps/cala     # Vitest
```

What is here:

- `src/lib/frame-source.ts`: the frame source. Given the files of a Miniscope
  folder it finds the numbered `.avi` series (`0.avi` or `msCam0.avi`, optionally
  zero-padded; `src/lib/video-series.ts` groups, ranks and sorts them), parses each header from a 64 KB prefix and
  the `idx1` region with the wasm `AviHeader` (`crates/cala/src/avi.rs`), and
  exposes `readFrame(globalIndex)` using `slice` on each file; a whole video is never
  loaded. A file is a local `File` or a hosted `UrlFile` (`src/lib/url-file.ts`),
  whose byte ranges `src/lib/range-reader.ts` fetches with HTTP `Range` requests. The frame rate comes from `timeStamps.csv`, else `metaData.json`,
  never from the AVI header (real 20 fps files declare 60).
- `src/lib/cala-wasm.ts`: the only importer of `crates/cala/pkg/`.
- `src/workers/frame-worker.ts` + `src/lib/frame-client.ts`: the worker that
  holds the frame source and the promise-based client; frames are transferred.
- `src/lib/viewer-store.ts`, `src/components/`: open-folder screen (directory
  picker, drag and drop; `lib/directory-picker.ts` uses `showDirectoryPicker` in read
  mode where it exists, else the `webkitdirectory` input), frame canvas, scrubber, play/pause, info panel.
- `src/lib/pipeline-plan.ts`, `src/lib/pipeline-stages.ts`: the streaming
  preprocess + motion pipeline. Three walks over the recording in small
  batches: preprocessing calibration (200 raw frames), motion warm-up template
  (200 preprocessed frames, pushed batch by batch into the corrector), then every frame through the front half of the
  preprocessing (hot pixels, global flicker, glow flattening, line removal), the rigid motion
  corrector (warm-up template, pinned running template) and the back half
  (background floor, noise map). Each batch yields per-frame shifts and
  downsampled previews of its last frame, plus the flicker offset and gain
  removed per frame. Runs in three workers (frame -> motion -> trace), one
  step per request; `src/lib/pipeline-store.ts` keeps at most
  `PIPELINED_IN_FLIGHT` requests outstanding (backpressure) and only the latest
  previews.
- `src/workers/slow-worker.ts` + `src/lib/slow-runner.ts`: the slow loop
  (cell discovery). With spare cores (`navigator.hardwareConcurrency` minus 5,
  at most 4; `?visits=N` sets 0 to 4) it only observes frames and hands its tile
  visits to `src/workers/visit-worker.ts` workers, one visit each at a time;
  visits out together never touch the same cells
  (`crates/cala/src/discover/shard.rs`). With none it visits tiles itself.
  It runs with the library's `SlowLoopConfig` defaults; a footprint's support
  is the significant single-peaked basin around its peak plus a measured skirt
  (the `basin-skirt` rule, see `tools/cala-eval/README.md`), and the
  statistics path refines a footprint only when the change exceeds the
  estimate's own split-half noise (`RefineGate::SplitHalf`). Two cells whose
  footprints overlap less than half merge only when the held-out test accepts
  the merge and their measured shapes agree within their own split-half noise
  (`MergeRule::SplitHalf`).
- `src/components/FovPanel.tsx`: the field of view, one image (raw,
  preprocessed, motion-corrected, background-removed or the model residual)
  with zoom, pan, a minimap and the cell overlay (contours or full-extent
  footprints, `lib/cell-overlay.ts`; zoom math in `lib/fov-layout.ts` and
  `lib/fov-view.ts`). The right-hand column: the run rail (`RunRail.tsx`: stage track,
  status line with the run's buttons or the Export menu, the alert line, Cells and Speed,
  and `MachineRow.tsx`: CPU threads, Memory, the GPU and its jobs), then the tabs
  (`SideTabs.tsx`): Run (`RunPanel.tsx`, with `Steps.tsx` and `TimeStrip.tsx`), Cell,
  QC, History, Compute (`Compute.tsx`), Settings (`SettingsTab.tsx`) and More
  (Correlation, Flat field, Raw file). The user guide's "The screen" says what each shows.
- `src/__tests__/`: frame source tests on synthetic AVIs (`synth-avi.ts`), and
  the app test with a fake frame client. The browser path is in
  `e2e/cala.spec.ts`.
- `scripts/real-data-check.mjs`: local-only check against a real recording
  (not run in CI; `node --experimental-transform-types`); also runs the pipeline stages
  headless on the first frames (`StageChain`, no flat field)
  (`--motion N`, `--motion-only`) and prints shift and flicker statistics and
  throughput (`--flicker-mode 0` turns the flicker stage off, for timing it).

## The example recording

The start page's **Open the example recording** opens a Miniscope folder served
over HTTP, so people can try cala without data of their own. It is shown only
when the build sets `VITE_CALA_EXAMPLE_URL` to the folder's base URL. The
deploy (`.github/workflows/deploy.yml`) points it at the public Cloudflare R2
bucket `calab-example`, folder `ucla-v4-ca1/` (the full 20-minute UCLA
Miniscope V4 CA1 recording, CC0), through the URL in the repository variable
`CALA_EXAMPLE_URL`: a custom domain on the bucket with a Cloudflare cache rule
(eligible for cache, edge TTL one month), so the files are served from
Cloudflare's edge cache. Without the variable the deploy falls back to the
bucket's r2.dev URL, which has no edge cache and streams too slowly for a
smooth run. The bucket is separate from the private donation bucket. The
same files are on Hugging Face,
[`MarcelMB/cala-example-v4-ca1`](https://huggingface.co/datasets/MarcelMB/cala-example-v4-ca1),
as a download mirror: its CDN is too slow over the single connection a browser
uses to stream the example.

- The folder holds the AVIs, a `metaData.json` (for its frame rate) and a
  `manifest.json` listing each file's path and size in bytes
  (`src/lib/example-recording.ts`). The files open as `UrlFile`s and run like a
  picked folder: random access, look-back, Final settle and Extract read byte
  ranges on demand. There is no folder handle, so runs download as zips.
- The host must answer `Range: bytes=a-b` with `206` and allow it over CORS:
  `Access-Control-Allow-Origin` for the app's origin, methods `GET, HEAD,
OPTIONS`, `Access-Control-Allow-Headers: Range`. Any static bucket or server
  that does this works (Cloudflare R2, S3, nginx), if it is fast over few
  connections: browsers send every request to one host over one HTTP/2
  connection (six with HTTP/1.1). `src/lib/range-reader.ts` reads small
  requests ahead to 1 MB blocks (except a file's header at byte 0, so opening a
  recording downloads a few MB), keeps up to 32 MB of sequential reads in
  flight, sends later requests to the address a redirect led to, bypasses the
  browser's HTTP cache, retries network errors and 5xx twice, and names the
  file on a `416` (the hosted file is shorter than listed) or a host that
  ignores `Range`.
- Prepare a folder from a recording (the raw folder is only read):

  ```sh
  node apps/cala/scripts/example-manifest.mjs <raw-folder> <out-folder> --fps 20 --device-type Miniscope_V4_BNO --name UCLA_V4_CA1_example
  ```

  `--files N` takes the first N numbered AVIs (all by default); `--fps` and
  `--device-type` write the `metaData.json`. Upload the printed AVIs and `<out-folder>`'s files into
  one directory of the host.

- Try it locally: serve the raw folder and the prepared files together
  (later folders shadow earlier ones; each needs the same subfolder name as the
  URL path), then start the dev server pointed at it:

  ```sh
  node apps/cala/scripts/range-server.mjs <dir-with-raw-as-v4> <dir-with-out-as-v4> --port 8791
  VITE_CALA_EXAMPLE_URL=http://127.0.0.1:8791/v4/ npm run dev cala
  ```

- Traffic: a 600 × 600 8-bit recording is about 7 MB per second of recording
  at real time; Discover at Max and the look-back re-reads fetch more. A full
  run of the 20-minute V4 recording (24 files, 8.0 GB) reads at least 8 GB; the
  first 6 files (5 minutes, 2.2 GB) about a quarter of that.
- The e2e test `e2e/cala-example.spec.ts` serves synthetic AVIs with
  `range-server.mjs` and runs the example through Discover.

## Sensor flat field (on by default)

Sensor pixel gain (about 5% SD, fixed to the sensor) rides over the tissue as
registration moves it, and motion-correlated traces pick it up as footprint
texture. The pipeline divides it out of the raw frames, with a gain map
estimated from the recording's own motion dither (`FlatFieldEstimator`, crates/cala):

- **Off the frame path.** Stage A (frame worker) keeps one copy of each process
  batch's raw frames until stage B returns that batch's shifts (a `shifts`
  message up the A<-B link), then transfers raw + shifts to
  `src/workers/flat-field-worker.ts`. At most four batches wait there; beyond
  that stage A drops frames for the estimator, it never waits. The worker pushes
  frames and, when due (first map after 150 s of frames, then every 60 s), runs
  the expensive `refine()` and posts the map to stage A and to the main thread.
- **Applied at batch boundaries.** Stage A calls `Preprocessor.setFlatField`
  before the next batch's front half, never mid-batch. The first map is a
  one-time switch from uncorrected to corrected frames; its frame is in the run
  record (`RunRecord.flatFieldApplied`), the status panel, and the export's
  `meta_json` (`flat_field`). Later refinements are small and applied as they come.
  The motion template and the calibration come from the first frames, so they
  are built before any estimated map exists (a stored map is applied before the
  motion warm-up, so then the template is built on corrected frames).
- **Per-device cache** (`src/lib/flat-field-cache.ts`, IndexedDB `cala-flatfield`):
  written at most once a minute and at the run end, read at run start; a map of
  another frame size is never reused. The key is a device serial from
  `metaData.json` / the live hello when there is one (`serial`, `serialNumber`,
  ...), else the live source name, else the recording folder name. Miniscope
  `metaData.json` has no serial (`deviceID` is a camera index), so folders are
  keyed by name. See `flatFieldKey` in `src/lib/flat-field.ts`.
- **Extract** applies Discover's newest map from frame 0 and estimate nothing.
- The Flat field tab shows the gain map at a fixed 0.9 to 1.1 range (no
  auto-contrast), the status, the last update's change, and the on/off setting
  (`PipelineOptions.flatField`, applied at the next start of Discover).

## Run stages and export

A run has named stages (design note: [docs/stages.md](docs/stages.md)):
**Discover** builds the footprint library while the recording streams by (for a
recording with look-back, which re-reads earlier frames for each new cell, and
a Final settle at the end that lets the footprints converge; there is no
separate Refine stage any more); and
**Extract** (recordings only; `src/lib/pass2-store.ts`, the older name) solves
the final traces. Discover's traces were solved with whatever library was
current at the time. Extract walks the recording again through the same three
workers and solves **every** frame with the **final** library, so cells found
late have traces from frame 0.

- **Recorded during Discover** (`src/lib/run-record.ts`, 17 bytes per frame, kept in
  full): the rigid shift `(dy, dx)`, the motion flags, and the global flicker
  `(offset, gain)`. Nothing is estimated in a replay: the frame worker replays the
  recorded flicker (`Preprocessor.frontFramesReplay`), the motion worker warps
  by the recorded shifts (the same WebGPU warp as Discover when available), and
  the trace worker solves with the final library
  (`FastLoop` option `initialLibrary`).
- **Background and noise** restart from the calibrated state. Calibration
  depends only on the first frames, so it is recomputed identically, and the
  back half is a deterministic function of the corrected frames in order, so
  replaying from frame 0 rebuilds the state Discover had at every frame. No
  checkpoints are needed while the whole recording is replayed.
- **End Discover** ends the stream at the frames read so far (the slow
  loop publishes its final library and Extract covers those frames).
  Extract runs after Discover by default (**Extract after Discover**,
  `stages.extract`; off, the run is Discover only) or with **Extract**, shows progress and frames/s, and the UI stays live (the
  work is in workers).
- Extract streams its traces (frames x cells float32, frame-major) into a file in
  the browser's origin private file system (OPFS) as it runs, so memory stays at
  a few batches whatever the recording length; the limit is browser storage
  quota (checked up front, with a clear error). Old files are swept when a new
  run starts. Without OPFS the matrix is held in memory, capped at 1.5 GB.
  Multi-day recordings are fine: the main-thread histories are bounded, the
  per-cell trace history splits its 256 MB evenly across all cells, the frame
  source reads one batch ahead (helps network drives), and opening a folder of
  thousands of AVIs reads headers 16 at a time.

**Export** (`src/lib/export.ts`; both are NumPy `.npz`, stored uncompressed,
written as a stream so nothing the size of the traces is held in memory; ZIP64
records are written for entries of 4 GiB or more). Chrome and Edge ask where to
save the file (File System Access API) and write straight into it; Firefox and
Safari build the file in OPFS and hand it to the download (disk-backed, no RAM).
`traces` is stored in Fortran order (column per frame, the same bytes as the
Extract's file, no transpose): `np.load` still returns the (cells, frames) array.
`meta_json.stages` lists the stages that ran, with counts and timestamps.

- `<folder>_cala.npz`, self-describing (format version 10, `EXPORT_FORMAT_VERSION`; read by
  `openCalaExport` in `@calab/io`, which refuses any other version): `frame_times_s` and
  `um_per_pixel` (each frame's time on the session clock and the pixel size, `docs/projects.md`), `traces` (cells x
  frames, float32), `traces_signed` (the same, unclipped; absent from a live
  run, which has no Extract), `cell_ids`, `centroids_yx`, `radii_px`, sparse footprints
  (`footprint_starts` / `footprint_pixels` / `footprint_values`, CSR over the
  flat pixel index `row * W + column`) with `fov_shape`, per-frame
  `motion_shift_yx`, `motion_flags` (bits: 1 template updated, 2 anomalous, 4 held (the
  previous shift kept: no reliable motion signal; a blank frame is also anomalous), 8 bootstrap,
  16 brightness outlier, 32 low peak quality), `flicker_offset`, `flicker_gain`, per-cell
  `first_seen_frame`, `qc_peak_snr`, `qc_pass` (1 / 0 / -1 not measured),
  `qc_flags` (trace statistics recomputed on the extracted traces over all of the
  file's own frames, the whole session; `src/lib/extract-qc.ts`; `meta_json.qc_basis`
  says which QC the file holds: `extract`, `discover` for a run with no Extract, or
  `provisional`, the live QC, when Extract's QC failed),
  `sampling_rate_hz`, `meta_json` (UTF-8 JSON: provenance and the
  cell table), the run's History bins and event log, and (format 5) `fov_mean` /
  `fov_max` (mean and max projections over Extract's frames, `src/lib/fov-projection.ts`)
  and `flat_field_gain`. The full layout is the header of `src/lib/export.ts`.
- `<folder>_cala_cadecon.npz`: only `traces` (QC-passing cells by default),
  `cell_ids` and `sampling_rate_hz`. Its `traces` are Extract's signed traces
  (the clipped ones for a live run). CaDecon's existing `.npz` import takes the
  one cells x timepoints array without asking; it then asks for the sampling
  rate (shown on the button's tooltip). Up to 512 MB of traces it is the classic
  C-order, non-ZIP64 file. Beyond that it is streamed like the main export, and
  CaDecon's importer (1 GiB limit, no ZIP64) cannot open it: for very long
  recordings use `np.load` on the cala `.npz`, or export fewer cells.

**Signed traces.** The trace solve keeps every trace non-negative (for
stability and against crosstalk between overlapping cells), so a quiet cell's
`traces` row sits at exactly 0 with half-rectified noise. Deconvolution (CaDecon)
wants a zero baseline with symmetric noise, so Extract also writes
`traces_signed`: each trace plus the residual's projection on the cell,
`c_i + g_i / m_i` with `g_i` the gradient of the cell's coordinate equation at
the converged solution (background terms included) and `m_i` its curvature,
the analogue of CNMF's `C + YrA`. Where the solve clips a cell, its negative
noise comes back; where it does not, `traces_signed` equals `traces` to within
the solver's tolerance. `traces` is unchanged, bit for bit
(`TraceEngine::set_signed`, `TraceEngine.setSigned` / `lastSigned` in JS).

```python
import json, numpy as np
z = np.load("raw_cala.npz")
traces = z["traces"]                      # (cells, frames)
signed = z["traces_signed"]               # (cells, frames), unclipped: for deconvolution
meta = json.loads(z["meta_json"].tobytes().decode())
```

## Animal projects

An animal folder of sessions as one project (design and index schema:
[docs/projects.md](docs/projects.md)). **Open a Miniscope folder** scans the sessions
(`discoverSessions`), probes them, and reads the project from
`<animal>/calab-project/` (folder I/O in `@calab/project`; the index `calab-index.json` is
a cache rebuilt from the run files). Project files of another version are named in a
warning and not read. The
session table (`components/ProjectView.tsx`) shows each session's stage status, shared
cell ids (`id_space`) and current result. Selected rows go into a run plan
(`lib/run-plan.ts`) of Joint chains and Separate sets that `lib/project-store.ts` runs
group by group through `lib/multi-run.ts`, writing each to `calab-project/runs/<id>/`
and updating the index from `MultiRunPlan.onProgress` as sessions finish. Recent
projects keep directory handles in IndexedDB (`lib/recent-projects.ts`). An experiment
folder of several animals is offered as one project per animal (`suggestSplit`).
**View results** opens a saved export read-only (`lib/result-file.ts` reads it lazily
through `ZipArchive` from `@calab/io`; `components/ResultView.tsx` hydrates a fresh cell
store, run history and FOV source and reuses the viewer's panels).

## Projects and runs

Whatever is opened is a project (design: [docs/projects.md](docs/projects.md)):
`OpenFolder` hands every pick (folder, drop, files, recent project) to
`openProject` in `src/App.tsx`, which opens it in `lib/project-store.ts`. A
picked folder's numbered series at any depth are grouped into kinds
(`src/lib/sessions.ts`: prefix, or device folder name for V4); the Miniscope
kind's series are the sessions, behaviour cameras are dropped, and an unclear
kind asks the user. Each session is probed in the frame worker (`probe`). A
project with one session (a recording folder, or a live stream) opens on its
recording; more open on the session table (`components/ProjectView.tsx`).

Every run is the run of a plan step (`lib/multi-run.ts`, `nextAutoAction` in
`lib/session-run.ts`, design: [docs/stages.md](docs/stages.md), "Sessions"):

- **Joint:** `FrameSource.openSessions` concatenates the sessions;
  `info.sessions` holds each session's span. One Discover and Extract;
  the export is cut per session (`ExportInput.frameRange`).
- **Separate:** each session is opened alone and run in turn, a run each. A
  single recording is a Separate step of one; a live stream too, whose run
  writes its live traces when it has no Extract.
- The run's folder is `calab-project/runs/<run id>/` with `calab-run.json`
  (written before the first frame) and each session's `cala-export.npz` at its
  stream ref, through the File System Access API (`readwrite` on the picked
  folder), or as one zip elsewhere (`ResultsSink` in `@calab/project`).
- Boundaries: `onSessionBoundary` in `lib/session-boundary.ts` is called by both
  engines and does nothing yet; `session` events go to the run's event log.

## Data donation

**Donate data** (bottom of the Run tab; only with a Supabase backend
configured, never for a live source) sends the open recording to the lab, either
public on DANDI (CC BY 4.0, citable, listed on the start page under "Browse donated
recordings") or CaLab only, as designed in `docs/data-donation.md`. Nothing is encoded or uploaded until the
donor is signed in (a real account, not the anonymous analytics session), has
filled the metadata form and ticked both consent boxes. `workers/donation-worker.ts`
opens its own `FrameSource` and encodes CALARAW1 chunks (`lib/donation-encode.ts`);
`lib/donation-runner.ts` stores them in OPFS, then creates the donation with
every file's exact size, uploads each file with a presigned PUT (3 retries) and
finishes; `lib/donation-store.ts` and `components/DonatePanel.tsx` are the UI.

## Live source (beta)

Cala's target is a recording in progress: frames arriving from the
acquisition board while the mouse is on the wheel, analysed as they come. A
live run has no frame count, no random access and no file to re-read, so the
pipeline runs on an unbounded stream.

**Transport.** The app takes frames pushed over a WebSocket by whatever is
acquiring (`src/lib/live-source.ts`): a text `hello` with the geometry and
frame rate (and optionally `name`, `serial` and `deviceType`, the model as a Miniscope
`metaData.json` names it, which picks the microscope preset), then one binary message per frame (16-byte header with the
acquisition-side frame index and a timestamp, then the raw pixels), then
`end`. Server push over a socket is the shape of the real target (a board
streaming into the browser; a Miniscope DAQ writing AVIs could be tailed, but
that is a file source with a delay, and it would couple the app to the DAQ's
file format, which is left as is). The socket lives in the frame worker, so
frames go straight into the pipeline; steps wait for frames instead of
reading them, which is the only backpressure a live source has. For now the
acquisition side is simulated: `scripts/live-sim.mjs` (`npm run sim-stream`)
streams a recording over that protocol, as the board would push it.

```sh
npm run sim-stream -- ~/data/session/raw              # a Miniscope AVI folder
npm run sim-stream -- $SIM_MOTION_S5 --fps 30 --loop  # a minisim recording
# prints ws://localhost:8765; paste it into the start page's live-source
# field, or open the app on  ?live=ws://localhost:8765
```

The path is a Miniscope AVI folder (AVIs with `metaData.json` and
`timeStamps.csv`) or a minisim recording: the sim directory, its `daq/` or its
`daq/Miniscope/`. Options: `--fps` (default: the recording's metadata, else
20), `--start N` (first recording frame), `--frames N` (stop after N), `--loop`
(wrap from the last frame to the first until stopped; the frame index the app
sees keeps counting), `--port` (default 8765), `--drop i,j` (skip those frames,
as a camera drop would) and `--buffer N` (drop frames when the client is not
reading). Frames are paced on a fixed schedule, and every connection gets the
recording from its start. The framing lives in `src/lib/live-sim-protocol.ts`
(unit-tested), the receiving side in `src/lib/live-source.ts`.

What changes in a live run:

- The plan is unbounded (`UNBOUNDED` in `pipeline-plan.ts`): the warm-ups
  are the same 200 + 200 frames, then batches until the stream ends, which
  bounds the plan at the frames received (also when it ends during a
  warm-up). The source keeps the first frames for the warm-ups' re-reads and
  releases them once the processing walk is past them; after that it is a
  queue (256 MB, 35 s at 600 x 600 and 20 fps) that drops the newest frames
  when the pipeline falls that far behind. Frames are indexed by arrival: a
  frame the source never sent, or one dropped here, is counted (the status
  bar shows received, dropped, missed at the source, and the fast loop's lag
  behind the stream in frames and ms) and the next frame follows, so traces
  and the motion record stay contiguous.
- No progress bar, no total, no raw-file tab. "Stop the live run" ends the
  stream at the frames received (the slow loop publishes its final library);
  "Restart" connects again, and the source streams from wherever it is then.
- A live stream runs Discover only: Extract cannot run (nothing to
  re-read; save the stream and load it as a recording later), so a live run has no record of the
  past beyond the traces the fast loop solved as the frames came in. The
  export (`src/lib/live-export.ts`) takes those: the cells of the final
  library over every frame, NaN before a cell was found and for frames the
  bounded trace history no longer holds. A live run does not re-extract old
  traces; the raw video saved by the acquisition is re-read downstream.

### Measured: the synthetic 5-min session streamed at 20 fps

`scripts/live-measure.mjs` drives a live run and a file run headless
(Playwright Chromium, `--enable-unsafe-webgpu`). Session: `synth_grin_5min`,
6,000 frames of 600 x 600 at 20 fps. Apple silicon laptop, headless Chromium
with WebGPU motion correction (slower than the desktop app's: the file run
processed 24 frames/s here against 175-215 in the app itself). The
live run is paced by the stream, so its throughput is 20 frames/s by
construction.

|                                                                 | live                                                                                                                                                               | file (Discover + Extract)     |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| frames received / processed / dropped (queue) / missed (source) | 6,000 / 6,000 / 0 / 0                                                                                                                                              | 6,000 read                    |
| frames forwarded to the slow loop / dropped there               | 5,952 / 0 (the first 48 precede its start)                                                                                                                         | 5,952 / 0                     |
| wall time                                                       | 301 s (300 s of stream)                                                                                                                                            | 249 s Discover + 79 s Extract |
| fast loop behind the stream                                     | steady state 0 frames (p99 0, max 6), a batch solved 38 ms (p99 53 ms) after its last frame; the processing walk starts 218 frames behind and catches up in 10.3 s | -                             |
| slow loop behind the fast loop (frames)                         | mean 8.2, p99 8, max 56                                                                                                                                            | mean 8.2, p99 8, max 56       |
| cells (final library)                                           | 290                                                                                                                                                                | 286                           |

The lag numbers hide one structural step: the pipeline's three walks mean
the processing walk starts when the warm-ups are done, about 200 frames
(10 s) behind the stream, and catches up at the pipeline's spare rate
(218 frames in 10.3 s here, about 41 frames/s against the 20 fps stream). Everything after that is the steady state, where a batch is
solved 38 ms (p99 53 ms) after its last frame arrived (the 8-frame batch itself is
400 ms of stream). The queue drops the newest frames when the pipeline falls
35 s behind; it never did here (queue max 335 frames, during the
catch-up), but a pipeline slower than the stream (a CPU-only motion stage on
a slow machine) would lose frames rather than memory. The simulator does not
model the DAQ's own frame drops beyond `--drop`; with a real board, the
arrival-indexed stream means a dropped frame shifts the trace timeline by one
sample at that point (it is counted and shown, not interpolated).

## Compression (experimental, `?compress`)

With `?compress` in the URL the run also compresses the preprocessed,
motion-corrected frames (the fast loop's input) into low-rank factors per
64 px tile and 600-frame window (`crates/cala/src/compress`, ported from
MiniMe), so past frames can be revisited without the raw video (Extract above
re-reads the file; the factors are for a source that has none). When the
recording has been read, the final library is out and every window is
compressed, the traces of the whole recording are solved again from the
factors with that library (back-fill): a cell found late gets its trace from
the first frame on, and the trace viewer shows the back-filled traces.

The files are factor format v2 (`CALAFAC2`: the tiling in the header, and per
pixel the variance the rank cut discarded and the share of valid frames; v1
files still read). A non-finite pixel is a missing sample. `?compress` with
`?factors=0` cuts plain tiles; the factor runs cut the frame on two grids
offset by half a tile and blend them (`compress/blend.rs`), which removes the
jump at tile lines. The randomized SVD runs two power
iterations.

- `src/lib/compress-feed.ts`: in the fast worker, cuts the stream into windows,
  quantizes each batch in tile order (int16, 1/64 grey level) and transfers it.
  Nothing is dropped, unlike the feed to the slow worker.
- `src/workers/compress-worker.ts` + `src/lib/compress-runner.ts`: writes the
  batches of a window to a file, compresses closed windows tile by tile from
  that file (yielding after every tile so incoming batches are written at
  once), and keeps the factors in `f<window>.bin`.
- `src/lib/window-store.ts`: the files, in the origin private file system
  (`cala-compress/<run>`, removed at the next page load); in memory for tests.
- Back-fill (`CompressRunner.backfill`): reads each factor file back
  (`FactorWindow`), rebuilds 16 frames at a time and solves them with a
  `TraceEngine` on the library the fast worker forwarded; one `traces` message
  per window goes to the main thread, where the first one replaces the live
  trace history (`CellStore.onBackfill`).
- `src/lib/compress-store.ts`: the compressor's status and back-fill for the Compute
  tab's Compress row (`compressRow` in `src/lib/compute-summary.ts`: windows, workers,
  fps, windows waiting, MB of factors; mean rank, ms per frame and the back-fill in its
  tooltip) and the once-per-run back-fill request.
- `scripts/compress-bench.mjs`: local timing of the WASM compressor on a
  window dumped by `discover_eval --compress-dump`.

### The compress pool

The compress worker shares each window's tiles with compress helpers
(`src/lib/compress-pool.ts`, `src/workers/compress-helper-worker.ts`). Only
the compress worker touches OPFS: it reads one tile at a time from the
window file, hands it to a free slot (itself or a helper), and writes the
answers in tile order. A tile's seed depends only on its window and index,
so the factor files are the same bytes for any number of workers. A helper
that crashes, cannot start or does not answer within 60 s is dropped and
its tile redone; a tile's error fails the window as before.

The widths (`compressPoolSize`) leave Discover its cores: while Discover
reads, 1 plus the cores no Discover thread uses (`cores - 6 - visit workers -
settle pool`); from its last frame on, when the pipeline's stage workers
are idle, `cores - 3 - visit workers - settle pool`; at most 4 each. On 10
cores that is 1 and 3, on 8 cores 1 and 2, on 16 cores 4 and 4. A live
stream keeps one worker while it streams. `?debug&cpool=D,E` sets both
(measurement). The Compute tab's Compress row shows the workers and their pace.

Window files waiting for compression are capped at 8 GB, or half of what
the origin may still store (`navigator.storage.estimate()`), whichever is
smaller. Past the cap the run's factors are given up: its files are
removed, nothing more is written, and the factors are unusable (a
recording's settle and Extract re-read the file and say why; a stream ends
at Discover's library). Discover is not touched. `?debug&cbacklog=GB` sets
the cap (measurement). In Chrome `quota - usage` came out at 10 GiB whatever
the disk, so the cap is 5 GB in practice
(`tools/cala-eval/results/2026-11-24-parallel-compress.md`).

### A live stream's settle and Extract on its factors (the default)

A live stream with Discover compresses on the two offset grids by default
(`factorsFromPage`, `factorRunPlan`; `?factors=0` turns it off), and after
the stream ends:

- the slow loop waits for the last window (`SlowRunner.factors`; the main
  thread's `FactorSettle` answers once the factors are `ready` or
  `unusable`, with a 120 s watchdog on the compressor), then runs the Final
  settle with look-back worker 0 serving frames rebuilt from the factors
  (`FactorReader`; NaN where a window never had a valid sample,
  `rebuildFrames`). The stream's slow loop is built with
  `jointUpdate 'refine'`: the cluster replay runs in the settle only.
- Extract solves each window from its factors without rebuilding a frame
  (`FactorExtractor`, ported from #437: `WindowProjector` takes the solver's
  functionals straight from the factors). A window where a pixel without
  data lies under a cell, its moat, a ring or a basis map is solved on
  rebuilt frames with the same engine and its missing-pixel fill, as before
  (`neverValidUnder`, `solveWindow`). Every window starts the solver cold, so
  the traces do not depend on which worker solved it. The windows go to the
  compress helpers (`WindowPool`; on 10 cores 6 of them,
  `?debug&cpool=D,E,X`), and `extracted` reaches the main thread in window
  order. `?debug&fextract=0` uses rebuilt frames throughout (measurement).
  On a 3-min 600 px stream Extract took 4 s on one worker and 1.5 s on six,
  against 24 s on rebuilt frames
  (`tools/cala-eval/results/2026-11-24-factor-extractor-speed.md`).
  The back-fill does not run, so the live traces stay.
- The export of a stream whose factors were usable keeps `traces_live` beside Extract's `traces` and
  `traces_signed`, names the stage sources and says so in `meta_json.notes`.

The look-back worker reads the factor files read-only through `getFile()`
(`factorFiles`). Each compression run folder holds a Web Lock, so another
tab's sweep leaves it alone. Factors take about 55 MB per 1,000 frames at
600 px in OPFS (about 2 GB for 30 min at 20 fps); there is no quota or
free-space check, and a failed write marks the factors unusable, so the
stream ends at Discover's library.

The switches on a stream: `?factors=0` runs it on Discover only, as before
(with `?compress`: plain tiles and the back-fill). `?compress` alone is a
factor run. `?review` adds the history review to whatever the run compresses
(offset grids on the factor routes, plain tiles with `?factors=0&compress`).
The compress worker exists on every page but `?factors=0`. A recording
compresses on the GPU by default (`?factors=gpu`; see `src/lib/factor-run.ts`):
its Final settle reads those factors when they are complete, and
`?factors=0` makes it re-read the file. A recording's Extract always replays
the file (`EXTRACT_FILE_REASON` in `src/lib/factor-run.ts`; see
`tools/cala-eval/results/2026-12-04-factor-trace-error.md`); only a live
stream extracts on factors. `?factors` alone on a recording runs
as with `?compress`.

### A recording's settle on factors compressed on the CPU (`?factors=file`)

With `?factors=file` (experimental) a recording's Discover compresses its
frames on the CPU, on the offset grids, instead of on the GPU (the default). Discover and its look-back are unchanged
(look-back keeps re-reading the file). Nothing ever waits for the
compressor beyond the last window:

- At Discover's last frame the slow loop asks the main thread
  (`SlowRunner.factors`, `FileSettleChoice`). More than one window (600
  frames) not yet compressed: the Final settle re-reads the file at once.
  Otherwise it waits for that last window (watchdog 120 s, slow-side limit
  150 s), then the slow worker switches look-back worker 0 to the factors
  over the port that carries its requests (`ServerSlot`, `FactorReader`),
  and the settle runs on rebuilt frames.
- Extract replays the file, as on every factor route of a recording.
- The Run tab and the export say which source each stage read and why
  (`settle_source`, `settle_source_reason`, `source`, `source_reason`,
  a note in `meta_json.notes`).

At 600 px one compress worker (about 40 frames/s) is slower than Discover
reads a file, so the settle often re-reads the file there; see
`tools/cala-eval/results/2026-11-23-factors-file-speed.md`. While the compressor is behind, its
waiting windows sit in OPFS as raw int16 frames (432 MB per window at
600 px), so a long backlog needs several GB of free disk; a write that fails
marks the factors unusable and the settle re-reads the file. A Joint run
takes the same route as a recording. `?factors=file` on a live
stream means `?factors`.

### History review (Advanced: **History review**, off by default)

With **History review** on (`factors.history_review`, under Advanced ›
Factors), the run looks every 8 compressed windows, and once more before the
Final settle, through the last 10 minutes of its compressed history
(`REVIEW_HISTORY_S`) for cells the slow loop missed
(`crates/cala/src/compress/review.rs`; not the History tab, which plots a
run's metrics). It reviews whatever the run compresses: the offset-grid
factors of a stream or a recording by default (each tile's spatial factors
weighted by its blending weights), plain tiles with `?factors=0&compress`.
It is off on a page without the compress worker (`?factors=0` alone).
`?review` turns it on for every run of the page (`review=N`: every N
windows) and `?review=0` off, whatever the setting (measurements). It is off
by default because on sims its candidates are real cells but the final
library does not change beyond run-to-run noise
(`tools/cala-eval/results/2026-12-01-history-review-quality.md`). With
`?review` one core is left for it: below 10 cores Discover has one visit
worker fewer (8 cores: 2 instead of 3, never fewer than
`MIN_VISIT_WORKERS`); the setting leaves the counts alone (they are fixed
when the page loads).

- `src/lib/compress-runner.ts`: every N compressed windows (on the CPU or the
  GPU) asks for a review of the factor files covering the last 10 minutes
  (`recentWindows`, `src/lib/review-history.ts`), with the newest library,
  over a port to the main thread. None after Discover's last frame (the final
  review takes over).
- `src/lib/review-pool.ts`: runs a review in 8 bands of grid rows over band
  workers (`src/workers/review-band-worker.ts`, `src/lib/review-band.ts`), at
  most `reviewWorkers` at a time while Discover runs (logical cores − 8, 1
  to 4). Each band reads the files from the run folder in OPFS and keeps only
  its rows of every tile, blending weights applied (`HistoryReview.setBand`);
  band 0's worker picks the candidates from every band's statistics
  (`finishBands`). Nothing is kept between reviews, so a run of any length
  (days, weeks) costs the same memory. One review at a time: one that comes
  due meanwhile is skipped.
- `src/lib/review-store.ts`: passes the candidates to the slow worker
  (`SlowClient.addReviewed`) and counts the cells added; the Compute tab's
  History review row (`reviewRow` in `src/lib/compute-summary.ts`) shows how often,
  the reviews and cells added, with the candidates and the last review's time in its
  tooltip.
- `src/lib/slow-runner.ts`: adds the candidates (`SlowLoop.addReviewed`, on
  probation like any add) once no tile visit is out.

A review keeps only what it reads of each window (the factors, not the
per-pixel means, discarded variances and valid shares).

**The final review.** The periodic reviews run every few windows, so the
last minutes of a run would never be reviewed. When Discover has read its
last frame and the slow loop waits for the factors, the main thread runs one
more review over the last 10 minutes (`src/lib/final-review.ts`), and only then
answers the slow loop, so the Final settle refines what it found too:

- A periodic review still running stops (`PeriodicReview.stop`), and the
  final review runs on the same band pool with `finalBands` workers at a
  time (logical cores minus 2, 1 to 4): the same candidates as one whole
  review.
- The candidates go to the slow loop; if a visit is out, the slow loop holds
  the factors' answer until they are added (`SlowRunner.factorsHeld`).
- The final review's work is bounded (the last 10 min, in 8 bands), so the
  settle waits as long as it makes progress. One that finishes no band within
  60 s (`FINAL_REVIEW_STALL_MS`), or fails, is dropped with a run warning, and
  the settle starts without it. Runs without a factor wait
  (`?factors=0&compress`) have no final review.

A window waits on disk (432 MB at 600 x 600) until it is compressed, so a
replay faster than the compressor (about 8 ms per frame) queues windows there.
A short last window keeps fewer components (the rank cut's white-noise test is
stricter on few frames) and costs more per frame, but on the synthetic test
session 200-frame windows gave traces as close to the truth as 600-frame
windows. Back-filled traces match the live ones closely for
cells that pass QC; for low-SNR cells they differ, because the factors drop
most of the noise such a live trace consists of.

## The machine: CPU, GPU and worker busy time

The rail's machine block (`src/components/MachineRow.tsx`) and the Compute tab
(`src/components/Compute.tsx`, `src/components/WorkDisplay.tsx`) put the machine
against what cala runs on it:

- `src/lib/compute-summary.ts`: the rail's GPU line (the adapter's vendor and
  architecture from `GPUAdapter.info`, primed once in `primeRunRecordContext`; a chip for
  motion when `motionBackend` is `webgpu`, and for the window compressor when the compress
  status's `backend` is `gpu`), the worker squares' heading (`11 on your 10 CPU
threads`, the CPU threads from `navigator.hardwareConcurrency`) and the Background
  jobs rows. The rail's CPU squares (one per thread) fill with cala's busy workers.
- Busy time: the slow, visit and look-back workers report through the slow
  worker's accounting (`SlowStatus.accounting`, `lib/work-meter.ts`), the frame
  loop's stages per batch (`StageBusyMeter`). The compress pool (tile compute
  per slot in `TilePool.busy`, plus the compress worker's own quantising, GPU
  uploads and back-fill) and the review worker (wall time of its reviews) send a
  cumulative `BusySnapshot` with their statuses (the compress worker at most
  once a second while it works); `SideBusyMeter` (`lib/side-busy.ts`) rates
  them into `WorkRates.side` at each work reading, counting an open span (a
  helper holding a tile, a review running) as busy until the next snapshot.
- `squareWork` adds those rows (kinds **Compress** and **Review**) for the
  worker squares and the rail's CPU figure; `workByKind`, the History and the
  time strip keep Discover's kinds only.

A browser exposes neither whole-machine CPU load nor GPU utilisation: every
figure here is cala's own workers' busy time.

## Long-recording display limits

The motion and flicker charts keep the latest 32,768 frames at full resolution
(about 27 minutes at 20 fps), so brief artifacts remain visible without chart
memory and redraw work growing with recording duration. Older chart samples are
discarded; pipeline progress and stage timing averages still cover the entire run.
Per-cell trace history (`trace-history.ts`) splits one byte budget evenly across
all tracked cells (a ring per cell, re-split as the library grows), so cells
found late in a long run get as long a trace as early ones.

The selected-cell trace viewer keeps a fixed-height whole-session min/max
overview, using 512 adaptive buckets per tracked cell (12 KiB per cell, at most
about 48 MiB for 4,000 cells, in addition to the full-resolution trace budget).
Coarsening preserves extrema and their original frame positions; timing within
a bucket is only a coarse summary, and gaps smaller than a bucket may disappear.
The zoom plot reads only full-resolution samples still retained. Older regions
remain navigable through the overview, with no reconstructed detail. Removed
cells release both histories unless the cell is selected; a restarted run clears
them. These summaries are for display, not analysis or export.
