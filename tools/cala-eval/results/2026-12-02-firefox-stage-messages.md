# Firefox runs cala a third slower than Chrome: worker-to-worker messages copy (2 Dec 2026)

Question: on the same Mac and recording, Firefox takes ~9:30 for a whole run against Chrome's 6:07,
with Discover the most behind (5:57 against 3:11). Where does Firefox lose the time, and can cala adapt?

Answer: **in Firefox a `MessageChannel` between two workers copies every transferred buffer (about
0.8 ms per MB, ~9.5 ms for an 11.5 MB batch of 8 600 x 600 frames), while a worker's own
`postMessage` to the page hands it over (~0.02 ms) as every browser does. cala sends each batch over
five such links (frame -> motion -> trace, trace -> compress, trace -> slow), so the trace worker and
the frame loop wait on copies. Relaying those links through the page (`lib/relay-port.ts`), and running
motion correction on the CPU, which is faster than WebGPU in Firefox, cuts Discover from ~5:57 to
4:58-5:13 and the whole run from ~9:30 to 8:27-8:52. Both are now automatic in Firefox only
(`channelsCopy`): the relay, and the motion backend timed at the start of Discover
(`lib/motion-choice.ts`). Chrome and Safari run as before.**

Branch `perf/stage-message-batching`, base `e16a9c72`.

## Setup

- M1 Max (10 threads: 8 performance, 2 efficiency), macOS 27.2. Installed Firefox 153 driven over
  WebDriver BiDi, system Chrome 158 over Playwright, headed.
- `vite preview` build of the branch on localhost; the 20-min UCLA V4 CA1 recording (23,711 frames,
  600 x 600, 20 Hz) from local disk as the hosted example (no network).
- Default settings: GPU factors, thorough Final settle. Busy % from the Compute tab's worker squares,
  stage times from the Run readout, once a second. Scripts and raw JSON:
  `runs/browser-workers-20261202/` on the SSD.

## The message cost (`bench-port.html`, ms per one-way message, 100 round trips)

| path                                   | Chrome 1.4 MB | Chrome 11.5 MB | Firefox 1.4 MB | Firefox 11.5 MB |
| -------------------------------------- | ------------: | -------------: | -------------: | --------------: |
| `MessageChannel` worker <-> worker     |          0.02 |           0.03 |           0.84 |            9.56 |
| worker <-> page (`Worker.postMessage`) |          0.03 |           0.03 |           0.02 |            0.02 |
| worker -> page -> worker (relay)       |          0.02 |           0.03 |           0.02 |            0.02 |
| nested worker                          |          0.02 |           0.03 |           0.02 |            0.02 |

A Gecko profile of a Firefox run put 12-18 % of the stage workers' CPU in `postMessage`; the frame
loop ran at 76 fps where the stages' own times allowed ~97.

## Motion stage times (ms a frame, first minute of Discover)

|         | motion (GPU) | motion (CPU) |
| ------- | -----------: | -----------: |
| Chrome  |          4.8 |          9.2 |
| Firefox |         12.8 |         10.3 |

WebGPU motion caps Firefox at ~78 fps whatever the links do, so the relay alone gains nothing there
(77 -> 78 fps); with CPU motion it goes 76 -> 96 fps.

## Whole runs (Firefox 153, one run each unless noted)

|                                                              |  Discover | Final settle |   Extract | whole run |    cells |
| ------------------------------------------------------------ | --------: | -----------: | --------: | --------: | -------: |
| as on main (GPU motion; Firefox 153 and Nightly 159)         | 5:56-5:59 |         2:17 | 1:06-1:07 |      9:33 | 783, 804 |
| CPU motion (`?gpu=0`)                                        |      5:59 |         2:14 |      1:02 |      9:28 |      781 |
| relay on the 3 stage links, CPU motion                       |      6:06 |         2:44 |      1:11 |     10:13 |      779 |
| relay on all 5 links, CPU motion (`?relay&gpu=0`)            |      4:58 |         2:17 |      1:02 |      8:27 |      765 |
| **automatic (no flags): relay on, CPU chosen at frame ~150** |  **5:13** |         2:24 |      1:05 |  **8:52** |      792 |

Relaying only the stage links moved the bottleneck to the trace worker, which still copied every
batch to the compressor and the slow worker; relaying those two links as well gave the gain.

## Chrome (one run each)

|                                                       |   Discover | Final settle |   Extract |  whole run |    cells |
| ----------------------------------------------------- | ---------: | -----------: | --------: | ---------: | -------: |
| as on main (morning)                                  |       3:11 |         2:00 |      0:46 |       6:07 |      787 |
| main's behaviour forced (`?gpu=1&relay=0`)            |       3:11 |         1:49 |      0:45 |       5:57 |      782 |
| relay on (`?relay`)                                   |       3:28 |         1:49 |      0:44 |       6:12 |      776 |
| motion trial on, relay off (first build of this, x 2) | 3:37, 3:28 |         1:58 | 0:47-0:48 | 6:32, 6:22 | 799, 825 |

The relay gains nothing in Chrome, whose `MessageChannel`s do not copy. The trial kept WebGPU both
times, but both runs were ~20 s slower in Discover than the two without it. The time went late in
Discover (frames 15,000-20,000) with the trace worker at 100 %, not during the trial (first ~5 s), and
those runs found more cells, so it may be run-to-run variation; the trial is limited to Firefox all the
same, where it decides something.

## What changed

- `lib/relay-port.ts`: `RelayRouter` (page) forwards relayed messages between workers; `RelayPort`
  (worker) stands in for a `MessagePort`, so the workers' code is unchanged. Each worker module imports
  it first, so its listener runs before the worker's `onmessage`.
- The frame, compress and slow clients make relay channels instead of `MessageChannel`s when the
  relay is on: `?relay` on, `?relay=0` off, absent on in Firefox only (`channelsCopy`).
- `lib/motion-choice.ts` and `MotionStage`: in Firefox with no `?gpu=` in the URL, a Discover run starts on
  WebGPU, times 6 batches there (after 4 untimed) and 6 on the CPU, and keeps the CPU only when its
  median is under 90 % of the GPU's. The motion worker keeps the choice for later runs of the same
  frame size (Extract replays on the chosen backend). `?gpu=1` keeps the GPU, `?gpu=0` the CPU. A run
  that chose the CPU records `motion_backend: wasm-faster`, and `runtime.motion_choice` says what
  decided (URL, browser, repeatable run or trial, with the trial's medians). Repeatable runs never
  time: WebGPU and CPU motion differ by float round-off (`gpu-motion.ts`), so the backend must not
  depend on machine load there.

## Caveats

- One run per setting for most rows; Max speed runs are not repeatable, so stage times and cell
  counts vary run to run (Firefox 765-804 cells, Chrome 776-825). The automatic Firefox run (5:13)
  and the flagged one (4:58) differ by about that much.
- Safari and WebKit were not benchmarked for the message cost; their runs show no sign of it
  (Discover within ~1 min of Chrome with 8 reported threads), so they keep `MessageChannel`s.
