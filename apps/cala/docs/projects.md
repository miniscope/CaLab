# Projects

The **project** is the unit of work. Most Miniscope experiments are many
sessions from one animal: cala opens the animal's folder as a project, with
one table of every session, its recording facts and cala status, a plan of runs
over any mix of sessions, and every result kept together in `calab-project/`.

There is one way in. Whatever is opened becomes a project through the same
code path and writes the same files:

| Opened                                            | Project                                                                                        | First screen                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------- |
| An animal folder of sessions                      | one session per recording folder                                                               | the setup page: table, settings, plan   |
| One recording folder (or files picked one by one) | one session, id `.`; its plan is one Separate step                                             | the setup page: one row, settings, Run  |
| A live stream                                     | one session, id `.`, whose stream has the role `live` and no files; no folder (zip at the end) | the setup page (`?live=<url>`: running) |

Every project opens on the **setup page** (`ProjectView`): its sessions, the
settings every run started there reads (`SetupSettings`), and **Run** (one
session) or the run plan with **Run plan** (several). Nothing is opened or run
before that click. **Run** starts the one-session step: permission to write is
asked, the project file and the run file (`planned`) are written before the
first frame, the recording is opened and the run page shows it running; its
results go into its run folder like any other run's. The run page shows the
settings used read-only (with their sources); **Restart** after a run ended
starts a new run of the same step with the same settings, and **Back to setup**
or **Change settings and run again** return to the setup page with the settings
kept. When the recording or stream cannot be opened, the setup page says why
and no run is left going.

Run is held, with the reason beside it, while the setup cannot start. A
recording whose files record no frame rate (no usable `timeStamps.csv` or
`metaData.json`) holds it ("Set the frame rate: the files don't record it")
until the frame rate override (`time.fps_override`) is set, on the setup page,
in a loaded config file or in the session's own settings. The override field
sits under the Data card's facts for every recording, since a file's rate can
be wrong and rates vary between microscope setups: it is marked only while a
recording without a rate leaves it empty, and once set the Frame rate tile
shows it as the override. A live stream is not held for it: its source reports
the rate when it connects (the override is used for one that reports none).

The project files are app-neutral: `@calab/project` (`packages/project`) owns
their schemas, reading, refusal, the folder I/O, config and cell-match files,
the index and the plan, so a CaDecon, CaBaNA or behaviour run writes into the
same tree. The shared model (every file, link roles, result scope, session
files, cohorts, `registerApp`) is described in
[`packages/project/README.md`](../../../packages/project/README.md); this page is
what cala does with it. Code on the cala side:
`src/lib/run-file.ts` (cala's run file), `src/lib/project-index.ts` (what the
table shows), `src/lib/cala-app.ts` (what cala registers with `@calab/project`),
`src/lib/project-store.ts` (the open project, its plan and `ProjectWriter`),
`src/lib/recent-projects.ts`, `src/components/ProjectView.tsx`. Every run is the
run of a plan step, through the step runner (`src/lib/multi-run.ts`,
[stages.md](stages.md), "Sessions").

## The project root is the picked folder

**Open a Miniscope folder** on the start screen (or a drop) picks the folder.
The sessions are found by `discoverKinds` and `chooseKind`: every numbered
video series at any depth, the Miniscope kind chosen. Behaviour cameras are
registered as streams of their sessions (`role: "behavior-camera"`, e.g.
`2026_11_10/14_02_33/BehavCam_0`) so other apps find them; cala never runs
them and they are not rows of its table. A camera in the same folder as the
Miniscope (`msCam*.avi` and `behavCam*.avi` side by side) would have the
Miniscope's ref, so it is not registered. A session's id is its folder relative to the picked folder, e.g.
`2026_11_10/14_02_33/My_V4_Miniscope`; a folder that holds the videos itself is
the session `.`, and its results sit at the root of each run folder.

### Miniscope or behaviour camera

A behaviour camera writes the same numbered `.avi` files as a Miniscope, so
each device folder's role is read from the metadata the Miniscope DAQ software
writes (`src/lib/device-roles.ts`), strongest first:

1. The recording's `metaData.json` (one folder up) lists its devices,
   `"miniscopes": ["img"]` and `"cameras": ["behav"]`; a device folder is named
   after the device (spaces as `_`).
2. Else the device folder's own `metaData.json`: a `deviceType` naming a
   Miniscope (`Miniscope_V4_BNO`, `Miniscope_V3`) or a camera (`Minicam-Mono-XGA`,
   `WebCam-640x480`), else an `ewl` field (Miniscope only). `gain` and `led0` do
   not tell them apart: a Minicam writes both.
3. Else the names: a `behav*` folder or prefix is a camera, a folder mentioning
   `miniscope` is a Miniscope.

When the metadata says which folders are Miniscopes, only those are sessions;
every other series is left out. A session with two Miniscopes (a dual-scope
rig) gives one row per Miniscope (`14_30_33/scopeL`, `14_30_33/scopeR`), and a
Miniscope folder renamed between days still gives every day. Joint mode
treats every row as the same field of view, so run the scopes of a dual rig as
Separate (or select one scope's rows). Without metadata, camera-named series are
dropped as before and anything still unclear is asked in the series chooser,
which marks the series it takes for a behaviour camera. Where older DAQ
software wrote `msCam*.avi` and `behavCam*.avi` into one folder, that folder's
metadata describes both, so only the names count there.

If the picked folder holds several animals (an experiment folder), the app
offers one project per animal first (`suggestSplit`): at least two top-level
subfolders that each hold at least two sessions and are not named like a
date (`2026_11_10`, `20261110`), a time (`14_02_33`) or a numbered session
(`day3`, `session2`, `7`). The user picks the animal to open, or opens it all as
one project. A folder that already holds `calab-project/calab-project.json` is
never offered a split. With the File System Access API the other animals are
added to Recent projects.

## The three files

```
mouse1/                                        data root: only ever read
  2026_11_10/09_00_00/My_V4_Miniscope/0.avi ...
  calab-project/                               the project folder (default here; or one the user picks)
    calab-project.json                         intent: the project, its sessions, the plan, current picks
    calab-index.json                           cache of the run folders (safe to delete)
    runs/
      2026-11-28_09-14-03_cala/                one run, one library
        calab-run.json                         config, inputs, stages, results, record
        2026_11_10/09_00_00/My_V4_Miniscope/   the stream ref as a path
          cala-export.npz
```

All three are JSON with an envelope: `format` (`calab-project`, `calab-run`,
`calab-index`) and an integer `version`. Each has a JSON Schema in
`packages/project/src/schema/`; the TypeScript types are generated from them
(`npm run gen:types -w @calab/project`) and a drift test keeps the two in line.
Every file is checked against its schema when read and before it is written.

A **stream** is one device's recording in a session; its **ref** is its folder
below the animal folder (`2026_11_10/09_00_00/My_V4_Miniscope`), the session id
plus the stream id. Refs are how every file names a recording.

### `calab-project.json`: intent

Small and hand-editable. It holds what the user decided, which nothing else can
rebuild:

| Key        | What                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `project`  | `id` (`p-` and 8 hex), `name` (the animal folder), `subject` (`id`, `species`, `notes`), `created`, `updated`                                |
| `sessions` | one per session: `id`, `start`, `label`, `streams[]` (`id`, `role`, `frames`, `previous_ids` after a rename, `overrides` per app), `files[]` |
| `defaults` | per-app default params (`{cala: {params_version, params}}`)                                                                                  |
| `plan`     | `id` (set at Start) and `steps[]`: `id`, `app`, `kind` (cala: `joint`, `separate`, `apply`), `streams`, `params`, `status`, `runs`           |
| `current`  | hand-set current results: `[{app, scope, stream, sessions, run}]` (cala's are `scope: "stream"`)                                             |
| `identity` | the cell-match files (`identity/m-NNNN.json`)                                                                                                |

```json
{
  "format": "calab-project",
  "version": 2,
  "project": {
    "id": "p-7f3a9c21",
    "name": "mouse1",
    "subject": { "id": null, "species": null, "notes": "" },
    "created": "2026-11-28T09:10:02.000Z",
    "updated": "2026-11-28T09:13:40.000Z"
  },
  "sessions": [
    {
      "id": "2026_11_10/09_00_00",
      "start": "2026-11-10T09:00:00.000Z",
      "label": null,
      "streams": [
        { "id": "My_V4_Miniscope", "role": "miniscope", "frames": 18000, "previous_ids": [] }
      ],
      "files": []
    },
    {
      "id": "2026_11_11/09_05_12",
      "start": "2026-11-11T09:05:12.000Z",
      "label": null,
      "streams": [
        { "id": "My_V4_Miniscope", "role": "miniscope", "frames": 18000, "previous_ids": [] }
      ],
      "files": []
    }
  ],
  "defaults": {},
  "plan": {
    "id": "2026-11-28_09-13-40",
    "steps": [
      {
        "id": "a",
        "app": "cala",
        "kind": "joint",
        "streams": ["2026_11_10/09_00_00/My_V4_Miniscope", "2026_11_11/09_05_12/My_V4_Miniscope"],
        "status": "running",
        "runs": ["2026-11-28_09-14-03_cala"]
      }
    ]
  },
  "current": [],
  "identity": []
}
```

#### Settings layers

`defaults.cala.params`, a step's `params` and a stream's `overrides.cala` are
partial cala params (any subset of `crates/cala/schema/cala-params.schema.json`).
A run's params resolve, lowest first: schema defaults → the microscope the
recording names (its preset's values at binning 1, `detected:<id>`; only while no
other layer sets an optics field, and never saved into the project or a config
file) → project `defaults` →
step `params` → the stream's `overrides` (only when the run has that one
stream: a Separate run, not a Joint one) → a microscope preset
(`crates/cala/presets/<id>.json`) → a loaded config file → the setup page's
edits. Picking a preset drops a loaded file's values and the edits of the
fields it sets (the last action wins). The run file's `config.sources` names
the layer of each requested value (`detected:<id>`, `project`, `step`, `stream`,
`preset:<id>`, `file:<name>`, `ui`). With no optics from any layer, a Miniscope V4
is assumed (1.6 µm per pixel). Project files store params at their `params_version`;
params of the version before this build's are read without the fields that version dropped
(`dropped` in `src/lib/cala-app.ts`: version 10's `compute.speed` and `compute.repeatable`, and
version 10's and 11's `lookback.enabled`, which when false is first read as `lookback.rate` 0);
params of any other version are never migrated: such defaults are named in the project's
warnings and not used, and such a config file is refused. Step params and stream overrides
carry no version: an old Speed field there is named as not a cala setting and not used. On the
setup page, **Save as project defaults** merges the edits, the preset's and a
loaded file's values into
`defaults` (and, in a one-session project, drops those keys from its session's
override); with **This session only** (one-session projects) they go into the
stream's `overrides` instead. With several sessions the setup page shows the
project's defaults as its base; a session with values of its own is marked
"(own settings)" in the table, and an edit made on the page still wins over
them in every run (the edits are the top layer). A block that
breaks the schema, or `defaults` of another params version, is named in a
warning and not used.

### `calab-run.json`: one run

The truth of one run, never edited by hand. One run is one config and one
library: a Joint chain is one run whatever its length, and each Separate
session is a run of its own. It is written **before the run's first frame**
(`status: "planned"`, its config complete), after each result is written
(`running`), and when the run ends (`finished`, or `stopped` with the reason,
also when the run is left or fails; a failed stage's reason carries its error
message). A run whose page closed, reloaded or crashed never writes its end: the
next open of the project reads a run file still `planned` or `running` as
`stopped` (reason `Interrupted: …`, the stage that was going `interrupted`), and
the session table says **interrupted**. When the browser may already write to
the folder, the open writes that into the run file too.

A CaDecon run file follows the same life where the browser may write to the
folder: when a run on a stream of the project starts (inside the click, which
asks for write permission) its run folder is opened and the run file is written
`running`, with the result `pending` (so CaDecon's current result for the stream
does not move). When the solver ends the file says `finished`, or `stopped`
with the reason (the user stopped it, it failed, it was reset or replaced); the
unsaved run's file keeps its result `pending`. **Save to project** then writes
the activity into that same folder and the result `written`. Where the folder
cannot be written (a folder picked through a file input, or permission refused)
nothing is written at the start and Save delivers the whole run as one zip.
CaDecon reads a run file still `planned` or `running` as interrupted, in
memory only. A CaDecon run loads only the cells that pass cala's QC by default
(the rule of cala's CaDecon hand-off: every cell when QC judged none); the
panel's toggle loads all cells. The choice is the run file's
`record.cells` (`pass_qc_only`, `qc_judged`, `in_export`, `loaded`).

The streams of one cala Joint run (results of one run that share one id space)
show as one card with a tick box per session; **Load N sessions together**
loads the ticked sessions as one CaDecon run. The loaded cells are those that
pass QC in any ticked session (all cells with the QC toggle off); a cell's
sessions where it fails QC stay out of the kernel fit and are still solved,
and only a session where its trace is not finite is skipped. Time is the
sessions one after another. The load is refused when the
sessions' cell id lists differ, when their frame rates differ by more than 1 %
or give a different maximum spikes per frame, or when the traces would take
more than 1 GiB. Subsets never cross a session: each session gets
`round(K × its length / mean length)` of them (at least 3), all of one size.
One kernel is fitted from all sessions; each cell gets one spike size,
searched over all its sessions together, and a per-session baseline and
alpha. Save writes one `cadecon-activity.npz` per stream under the one run
folder, each with the stream's own frame rate and frame times, and the run
file has one result per stream. Its `record.mode` is `joint`;
`record.sessions` lists each session's `stream`, `start`, `start_frame`,
`frames`, `fs`, cells, skipped cells, subsets, the session's kernel read from
its own subsets beside the others' (`kernel_check`, with `z_tau_decay` and
`flagged` beyond 3 standard errors) and the median alpha ratio;
`record.kernel_spread` gives the subsets' kernel spread and
`record.subset_size` the subset size. The activity file adds `spike_size`
(one per cell); its metadata adds `size_session` (the session whose size the
search kept) and `spike_size_busiest_alone` (the size the cell's busiest
session would give alone), for comparison. A single stream loads and runs as
before.

Every CaDecon run file also records `record.kernel_limits`: which hard limit
of the bi-exponential fit the run's kernel rests on, so a reader can tell a
measured rise time from a limit of the fit. It holds the tau rise floor
(one frame, 1/fs; over several sessions the slowest frame rate's), tau rise
over that floor, tau decay over tau rise against the ratio bound 1/0.99, the
margin (a value within ×1.05 of its limit counts as on it), `rise_at_floor`,
`ratio_at_bound` and `rise_not_resolved` (either of them), and for the fast
component of the subset fits in the final-selection window (which is never
used to solve) `fast_at_limit` (more than half sit on the slow-dominates gate
or a time ceiling), their median share of the model's area and the per-limit
counts. It is null when the run made no fit, and it changes no result.

`record.all_data_step` records, per session in `sessions`, how far one more
kernel step on every cell of the final pass would move the run's kernel: the
cells that fed it (passing QC there, finite, with counts), the all-data
bi-exponential fit, `t_peak_step` and `fwhm_step` (log2 of all-data over the
run's kernel, octaves) with their one-step jackknife errors `t_peak_se` and
`fwhm_se` (leave one of 8 groups of cells out, cell i of the session in group
i mod 8, from the per-group sums of the kernel fit), `at_limit` (a fit sits on
the rise floor or ratio bound of `kernel_limits`), `resolved` (the all-data
fit and every replicate found a transient of one fit mode, off those limits)
and `moves` (a resolved step beyond 2 errors). `seconds` and `final_pass_seconds` give its
wall time and the final pass's. A stop during the step cancels the step only:
the run stays finished, `sessions` is empty and `skipped` says why. It never feeds back into the kernel; null when
the run stopped before the final pass ended.

On screen, a load of several sessions adds a strip of session blocks (as wide
as their frames, in one colour per session) above the raster, lines at the
session boundaries in the raster and both trace views, and darkens each
(cell, session) tile that fails QC; the raster keeps one colour range over
the whole matrix. A **Sessions** tab beside Kernel shows one row per session:
its activity (events per cell per minute, log axis 1 to 1000), its own tau
decay (the median of its subsets, with their spread) against the pooled
kernel and the spread of all subsets on an axis fixed at 0.5× to 1.5× the
pooled value, the check's z (⚑ and a hollow dot for a flagged session), its
median alpha ratio on a fixed ×0.5 to ×2 axis, and its QC-pass count; below,
tau decay by session start, on the true start times when the project knows
them. The Kernel Shape panel draws the subsets faint in their session's colour,
one median free kernel per session, and the run's kernel bold. The Trace
Inspector shows the cell's spike size, the session that set it, and its alpha
by session on the ×0.5 to ×2 axis. These views read results the run already
made; they change nothing that is saved. A single stream has no Sessions tab.

| Key       | What                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run`     | `id` (`<local time>_cala`, its folder name), `app`, `app_version`, `engine_version`, `git_commit`, `project`, `plan` (`{id, step, kind}`), `status`, `stopped`, `created`, `updated`                                                                                                                                                                                                                                          |
| `inputs`  | one per stream read: `role` (`video`, `live`), `stream`, `recording_start`, `frames`, `files`, `width`, `height`, `bit_depth`, `fps` (`{value, source}`), `start_frame` on the run's frame axis                                                                                                                                                                                                                               |
| `links`   | other runs this one reads: a seeded run's `seed`, an Apply run's `library` (`src/lib/seed.ts`); empty otherwise                                                                                                                                                                                                                                                                                                               |
| `config`  | `schema` (`cala-params`), `params_version`, `requested` (what the setup page or a config file asked for), `sources` (pointer → `ui`, `file:<name>`, `preset:<id>`, `project`, `step`, `stream`), `ignored` (unknown keys of a config file), `resolved` (every param), `fingerprint`                                                                                                                                           |
| `derived` | the frame rate in force (`/time/fps`), which every export's `sampling_rate_hz`, its QC and its history use: `{value, source: 'override', method: '/time/fps_override'}` when the config sets `time.fps_override`, else `{value, source: 'data', method, stream: 0}` from the first stream's files (`method` as that input's `fps.source`); empty when neither gives a rate. `inputs[].fps` stays what each stream's files say |
| `stages`  | the stage log (Discover, Extract) with outcomes and times; a Discover-only run ends it with Extract `skipped`                                                                                                                                                                                                                                                                                                                 |
| `results` | one per stream, `scope: "stream"`, `sessions: []`: `stream`, `status` (`pending`, `written`, `skipped`, `failed`), `note`, `artifact` (`cala-export`), `path` (below the run folder), `id_space`, `cells`, `library_version`, `frame_range`, `boundary`, `created`                                                                                                                                                            |
| `record`  | the rest of the run record ([run-record.md](run-record.md))                                                                                                                                                                                                                                                                                                                                                                   |

Every `cala-export.npz` carries the run file as it was when the export was
written, as `meta_json.run`, so a lone export still says how it was made.

The export is format version 10, read by `openCalaExport` in `@calab/io` (any
app reads it the same way; an export of another version is refused, never
converted: run the session again). Besides the footprints, traces, motion and
QC it holds what downstream apps align on:

- `frame_times_s` (float64, one per frame): each frame's time in seconds on
  the session clock: the recording's `timeStamps.csv` as recorded (a behaviour
  camera's `timeStamps.csv` in the same session is on the same clock), or the
  acquisition side's times for a live stream. When the session has no time per
  frame (no file, or its rows do not match its frames: the open warns), it is
  frame index ÷ frame rate from the session's first frame. `meta_json.frame_times.source`
  says which: `timestamps`, `stream`, `rate`, or `none` (no rate: NaN).
- `um_per_pixel` (float64 [1]): the size of one frame pixel at the sample, µm,
  with `meta_json.um_per_pixel_source`: `optics` (the run's optics) or
  `assumed:miniscope-v4`; NaN and null when the run set a pixel diameter without
  the optics. With spatial binning it is the binned pixel's.
- `meta_json.spatial_binning` (1 or 2): the run's spatial binning. Footprints,
  `fov_shape`, the FOV images, the flat-field map and the motion shifts are on the
  binned grid (`fov_width` × `fov_height`, px); `meta_json.recorded_width` and
  `recorded_height` give the recording's frame as saved.
- `keep_mask` (uint8 [H, W], 1 = kept): the run's final keep region, the pixels
  of the registered frame that held data in every frame of Discover
  ([stages.md](stages.md), Keep region). Footprints are 0 outside it, and Extract
  solved every frame inside it. `meta_json.keep` gives `area_px`, `fov_px`,
  `bounds_px` (`top`, `bottom`, `left`, `right`: the band lost at each side) and
  `cells_dropped` (cells removed because their centre left keep; null: not known).
  Every session of a Joint run carries the run's keep. Absent when the run
  reported none.

A result is `written`, with a `path`, only once its file is on disk. When a
write fails, the run stops: the session whose file failed, and in a Joint run
the sessions after it, are `failed` with the cause in `note` and no `path`.

### `calab-index.json`: the cache

The streams the scan found (`ref`, `role`, `start`, `frames`, `fps`, size, bit
depth, `missing`, `previous_refs`), a summary of every run (`id`, `app`,
`kind` (its plan step's), `status`, `folder`, `plan`, `fingerprint`, `streams`
with their status and boundary, `stages`, `links`) and every written result
(`run`, `app`, `scope`, `stream`, `sessions`, `artifact`, `path` relative to the
project folder, `id_space`, `cells`, `library_version`, `created`). It is rebuilt from the run files and the scan on
every open (`rebuildIndex`), and updated after each run-file write; deleting it
loses nothing.

### Cell identity

`id_space` says where a result's cell ids come from: `cala:<run id>`. A run is
one library, so all its results share one id space; a Joint chain's sessions
share cell ids (cell 7 is the same neuron in each), and each Separate session
has its own. A seeded run that finishes writes its lineage match,
`identity/m-NNNN.json` (`calab-cell-match`): every seed id still among its
cells pairs with the same id in the source run's id space. Matching by
registration is not built.

The session table's **Cell IDs** column letters the id spaces that several
sessions' current results share (`A`, `B`, ...) and colours those rows'
edges; `own` marks a session with ids of its own.

### Rules

- **The project folder.** `<picked folder>/calab-project/` by default. **Choose
  another folder...** writes to a folder the user picks instead, which then
  plays its role; Recent projects keeps its handle. A raw data folder is only
  ever read.
- **Current result.** Per app and per stream: the one `current` picks by hand
  when that run still has a result for the stream, else the newest. **Set
  current** in a row's results writes the pick to `calab-project.json`.
- **Plan on disk.** Each plan edit (add, move, remove, clear, re-plan) is
  written to `calab-project.json` at once when the browser already allows
  writing; else it is kept in memory and written at **Run plan**, which asks
  for permission and writes the plan (with its id) before the first step runs.
  A step starts with its run (`running`, its run id in `runs`), leaves the plan
  when the run finishes (its run file keeps a copy), and stays, `stopped`, when
  the run stops, to start again.
- **A run folder is never reused.** A suffix is added when the id is taken.
- **Written whole, then swapped in.** A writable stream writes to a swap file
  that replaces the file only on `close()`, so a reader sees the old file or
  the new one, never half.
- **Refusal, never migration.** Every project file is version 2 and is read
  only at that version. A `calab-project.json` that cannot be read (bad JSON, a
  schema error, an older or newer `version`) opens the project read-only: the
  table shows the runs, nothing runs, and the file is never written over. For
  a file made by an older CaLab, **Start fresh...** (after a confirmation) sets
  the `calab-project/` folder aside as `calab-project-v<version>-<local time>`
  and starts a new project in its place. Nothing is deleted: the folder is
  renamed where the browser can, else copied, the copy checked file by file,
  and only then the original removed. It needs a folder the browser can write,
  opened from the animal folder itself (not a results folder picked elsewhere). A run file that cannot be read is named
  and left out of the index; run the sessions again to make new results.
- **Renamed folders.** A session whose folder is gone is matched to a new
  folder with the same start time and frame count (exactly one candidate); its
  results follow it and the old id goes to `previous_ids`. Unmatched, it stays
  in the table flagged missing.

## The session table

Columns: the session, its date (`recordingStartTime`), its length (frames and
duration), then **Discover** and **Extract** ("skipped (Discover only)" for a Discover-only run), from the current result's run (else the latest run with that
session, with a note when it was skipped or failed), **Cell IDs**, **Library**
(a placeholder until saved libraries), and the **current result** (run and
cell count). **Results** opens a row's results: each run, when it was made, its
cell count and export path, **View results** and **Set current**. The current
result has **View results** in its cell too.

## View results

**View results** opens a saved result (the session's `cala-export.npz`) in the
normal viewer, read-only, looking as the app did right after a run on that
session: the field of view with the footprints and contours, the QC table and
colours, the selected cell's footprint and trace, the History plots and event
log, the stages that ran, and the flat field. There are no Discover or
Extract controls (a new run starts from the table); **Back to setup** returns
to it.

Code: `openCalaExport` in `@calab/io` (reading an export), `src/lib/result-file.ts` (the viewer's view of it), `src/components/ResultView.tsx`
(the screen), `ProjectStore.resultFile` (finding the file: through the results
folder's handle, or among the files of a folder picked through a file input).

- **The file is read lazily.** `ZipArchive` (`@calab/io`) reads only the
  archive's directory (ZIP64-aware), then each small array as it is needed.
  `traces.npy` is never read whole: it is stored Fortran order (frame-major),
  so a block of frames is one byte range, read about 16 MB at a time into the
  trace viewer's store (the same bounded `TraceHistory` the live viewer uses:
  every cell keeps a whole-session overview, and full-resolution detail up to
  256 MB across all cells). A C-order `traces` (a file re-saved by NumPy) is
  read once and transposed per block.
- **What each panel shows.**
  - Field of view: the export's `fov_mean` and `fov_max`, each drawn
    with the display range stored with it (fixed from the recording's bit
    depth, never fitted to the pixels: see `src/lib/fov-display.ts`). The lo/hi
    inputs still set a range by hand.
  - Cells: footprints from the CSR arrays, QC from `qc_peak_snr`, `qc_pass`
    and `qc_flags` (the export holds no other QC metric, so the rest of the QC
    table reads n/a; there is no residual map and no demixing neighbours).
    They are the QC `meta_json.qc_basis` names: `extract`, recomputed after
    Extract on that session's own traces over the whole session
    (`src/lib/extract-qc.ts`); `discover`, Discover's QC at its end for a run
    with no Extract; or `provisional`, the live QC, when Extract's QC failed.
  - Traces: Extract's traces (the live viewer shows Discover's online traces).
  - History and event log: `history_L{k}` and `run_events_json`, read back with
    `StreamHistory.fromExport`. A Joint run's sessions each hold the whole
    run's history, on the run's time axis.
  - Stages: `meta_json.stages`. Flat field: `flat_field_gain` (format 5).
  - Keep region: `keep_mask`, drawn as an outline over the FOV images and the
    factors inspector's frame views.
  - Recording: the export's own facts (length, rate, cells, app version,
    format).
- **Only format 10 opens.** An export of format 9 or older is refused with
  the reason (`openCalaExport`): run that session again.
- **Show factors** (Result tab, Advanced; `src/components/FactorsInspector.tsx`,
  arithmetic in `src/lib/factor-inspect.ts`, reads in `src/lib/factor-source.ts`). The
  factors are not in the export: they stay in the compress worker's OPFS run folder
  until the next compressing run starts. So the inspector opens only for a result of
  the run whose factors this page still holds (its run id, and for a Separate step its
  last session; `factorsUnavailable`); otherwise the toggle is disabled with the reason.
  Beside the factor files a factor run keeps the compress input of one stream frame in
  300 (`s<k>.f32`, frames 150, 450, ...: the frame the fast loop solved, registered, flat
  field applied, background floor removed) and each session's newest noise map
  (`n<s>.f32`, `Preprocessor.noiseSigma`). What it shows:
  - Raw, Rebuilt: the replay frame (below) and the frame rebuilt from its window
    (`FactorWindow.reconstruct`), grey on the export's `fov_max` range (the same
    domain) or the levels set by hand. With the kept samples as Raw, Raw and Difference
    snap the frame to the nearest one with a raw view.
  - Difference: `(raw − rebuilt) / σ`, purple to orange on ±3 (or the range set by
    hand).
  - Leftover: per pixel `discarded / σ² − 1`, where `discarded` is the variance the rank
    cut removed over the window (`TileFactors.discarded`, stored at compression over
    every frame), averaged over the tiles covering the pixel
    (`FactorWindow.discardedMean`). That is the per-tile residual, not the blended
    rebuild's (which is at most it); for the session, **Scan** reads every window once
    and averages the window maps by frames. No data (NaN, dark grey) where the pixel
    misses a sample in some frame of the window (`FactorWindow.alwaysValid`: the
    compressor counts missing frames as zero residual) or `discarded` is exactly 0 (a
    constant pixel, e.g. outside the lens): `discardedOf` in `factor-source.ts`. Purple
    to orange on ±0.5 (or the range set by hand); the legend gives the map's min, median
    and p99 (`mapSpread`). Real data sits near 0: see
    `tools/cala-eval/results/2026-12-04-factors-leftover-range.md`.
  - Tiles: both grids of the offset tiling (A: cuts at multiples of 64 px; B: offset by
    half a tile, dashed), shaded by rank (0 to 64) or explained variance (kept / total
    mean-removed energy, 0 to 1). A clicked tile draws the outlines of the cells over it
    and opens its component panel (`src/components/FactorComponents.tsx`) in the right
    column in place of the tabs (hidden, not unmounted), until **Close**, a switch of the
    clicked grid (A or B) or the inspector's end. The panel holds the window, the kept
    rank and the explained share, the spectrum (each kept component's s² over the tile's
    energy, the column norms of `spatial`, log axis 1e-4 to 1, then one bar for all the
    energy the cut dropped: only kept components are stored), and one row per kept
    component, largest first (`componentRows`): its share, its spatial component as a
    unit vector (±4/√pixels), its time course over the window as a unit vector
    (±4/√frames, the window's times from the session start on the axis, a marker at the
    frame on screen) and its lag-1 autocorrelation against the keep rule's cut,
    `max(0.2, 4/√frames)` (`keepThreshold`, mirroring `CompressConfig::default`). The
    rows are read once per window and tile from the shown window (`InspectedWindow`), so
    the panel never mixes one window's stats with another's components. A clicked row
    tints its spatial component over the tile on the image (the same fixed range).
  - Zoom and pan: the field of view's (`components/ZoomPan.tsx`, shared with `FovPanel`),
    inside the image's fixed box; the image and overlay canvases sit in one transformed
    layer, so grids, the picked tile and the tint stay aligned, and a click maps through
    the overlay's zoomed rect.
  - Timeline: the session's windows, coloured by mean rank or mean leftover after a
    scan, the current frame, and with the kept samples as Raw those frames as ticks.
  - Raw views come through `RawFrames` (`factor-source.ts`: which frames have one, and
    each one's frame). `chooseRawFrames` (`src/lib/replay-frames.ts`) picks the source
    when the inspector opens:
    - **Replay frames** (`ReplayFrames`, every frame of the session): the replay-frame
      worker (`src/workers/replay-frame-worker.ts`) opens its own `FrameSource` on the
      run's files (a Joint run's sessions together, so a frame of the run's axis maps to
      its session's file and frame as in look-back) and preprocesses one frame at a time
      by look-back's replay path (`ReplayReader` over `LookbackReader.prepare`: the
      recorded flicker and the newest flat field, the session warp and the recorded
      rigid shift, then `backFramesRegistered`). Each frame is a block of its own,
      started from its session's final back-half state, so a frame's view depends on
      the frame only. What it needs is what the pipeline store keeps of the newest run
      (`replayInputs`: plan params, `RunRecord.snapshot()`, the newest flat-field map,
      and a copy of the newest back state of each session, kept from look-back's feed;
      after `stop` until the next start), with the files the run read
      (`heldFactors.source`). A read asks for the next `READ_AHEAD` frames too and
      cancels queued reads it no longer needs, so play finds frames ready.
    - **Kept samples** (`keptInputFrames`, one frame in 300) when `replayUnavailable`
      says why not (no look-back, hence no back state; a live stream; a gap in the
      record; no state for the session) or the recording does not open. Raw and
      Difference then exist only on those frames. There is no re-grant of folder
      access: the factors live only in the page that ran the run, which holds the
      `File`s it read.
  - Replay vs compress input: replay applies the corrections as they stand at the end of
    the run, the compressor those of each frame's time. At the kept samples of the
    session the inspector measures `|replay − sample| / σ` (`replayGap`, median and 99th
    percentile over pixels) and the shift in {−1, 0, 1}² px that minimises it (0: the
    two are registered alike), one frame at a time behind the frames on screen
    (`measureReplayGap`); the line above the grid controls shows the median over the
    frames, its "?" the 99th percentile and any frame closer with a shift.
  - Play (`startPlayback` in `src/lib/viewer-store.ts`, shared with the Raw file tab, and
    the shared `Transport` controls): never steps before the previous frame is drawn,
    and with `keepRate` advances every frame that fell due, so a speed above the
    display's refresh rate skips frames and time spent reading does not count (a slow
    read slows play). Rebuilt steps through every frame, Raw and Difference through the
    frames with a raw view (`playNext`: every frame with replay frames); Leftover does not play; **Loop the session**
    wraps to its first frame. Speed is in frames per second (1 to 240, the recording's
    rate by default); the readout shows the frames advanced and drawn in the last
    second. Play never starts by itself.
  - Reads: `FactorSource` keeps up to three decoded windows (`KEPT_WINDOWS`: the one on
    screen, the one asked for, one read ahead) and reads the window after the shown
    one ahead. Window reads may overlap and resolve in any order: the inspector takes a
    result only for its newest request, and the image keeps the last frame drawn until
    the asked one is ready (no placeholder between windows).
  - Levels: Raw and Rebuilt draw on black and white levels held by hand
    (`RangeControl` with the declared range): they start at the export's `fov_max`
    range and change only by typing; the button restores the declared range. Difference
    has its own range, ±3 to start with. There is no fit from the data.

## Run plans

Selected rows go into the **plan** as steps:

- **Run selected jointly**: one Joint step through those sessions in start-time
  order: one run, one library, cell ids shared.
- **Run selected separately**: one Separate step per session: a run and a
  library each.

A session is in one pending step at most (adding it again moves it), and a
Joint step of one session is a Separate step. Steps can be reordered and
removed. **Run plan** asks for permission to write, writes the plan, then
runs the steps one after another; each step is one run (its run file's
`run.plan` names the plan and step), and each session's current result updates
as its results are written. If a stage fails or is cancelled, or a session's
recording cannot be opened, the plan stops (the setup page and the run file say
why):
results already written stay, and the steps not finished stay in the plan to
start again. **Back to setup** in the viewer's header returns to the table
(stopping a running plan).

## Live streams

A live stream (**Connect**, or `?live=<url>` on load) is a one-session project
in memory: the session `.`, its stream's role `live`, no files and no folder.
Its run starts on connect; its run file is written (`planned`) before the
first frame, into the run's zip, which downloads when the run ends. The
results are the stream's traces as the fast loop solved them (`live-export.ts`)
or, on a factor run, Extract's on the stream's factors. A stream that found no
cells writes its run file with the result `skipped`. **Restart** connects again
as a new run.

## Reopening

Chrome and Edge keep the picked folder's handle (and a chosen project
folder's) in IndexedDB (`cala-projects`, `recent`); **Recent projects** on the
start screen reopens one with a click (the browser asks for permission again).
Other browsers pick the folder again; each run downloads as
`calab-project_<run id>.zip`, the run's folder with the project file and the
index as they were when it ended, to unpack into the animal folder; the next
open reads it.

Until the project file is written to the folder (no permission yet, or no File
System Access API), its draft is kept in IndexedDB (`calab-drafts`, keyed by
the folder name and each stream with its first video's size and date). The
next open of the same folder uses the draft when the folder has no project
file, or when the draft is newer than the folder's file of the same project; a
warning says so. The draft is removed once the file is written to the folder.

A run that goes into a zip keeps its `calab-run.json` in OPFS
(`calab-saved-runs/`) until it ends. If the tab closes or crashes first, the
next open of the project offers **Download run file**, and a step left
`running` is marked `stopped` so it can start again.

## Session boundaries in Joint runs

A Joint chain runs its sessions as one recording. At each boundary cala
re-registers the new session to the previous one (rotation and a wide
translation), re-seats the flicker reference, and carries the background floor
and noise map into the new session's brightness. See
[stages.md](stages.md#boundaries). Separate runs start each session fresh and
need none of this.

Each boundary also gets a health flag (ok, warning or failed, with the reason;
[stages.md](stages.md#boundary-flags)). It is stored with the session's result in
the run file (`results[].boundary`, the export's JSON form) and so in the index
(`runs[].streams[].boundary`),
and the session table shows it as a badge on the row of the session that
starts at that boundary, with the reason as its tooltip. A failed boundary's
badge offers **Re-plan as Separate**: the chain's sessions go into the run plan
as Separate runs (only the plan changes; nothing starts). View results shows
the flag of the result's session.

A Joint run's Final settle reads the factors Discover wrote, as a
recording's does (the GPU route by default, `?factors=file` the CPU one), whose
windows end at every session start. `?factors=0` makes it re-read the files.
The settle falls back to the files as a whole, never one session at a time (`docs/stages.md`, "A Joint
run on factors"). Every session's Extract replays its file, as a recording's does, so the
traces written to each run folder are solved on the recorded frames.

## Not yet (later PRs)

- A Joint run takes no stream `overrides`.
- The plan view has no editor for a step's `params` (hand-edit the file).
- Safari before `createWritable` in OPFS keeps no copy of the run file (the draft
  project file is kept).
- "When defaults have moved": a loaded run file is not compared against today's
  defaults.
- A live stream's results folder cannot be picked before it starts: its run is
  always a zip.
- Extending a Joint run from its library, the **Library** column.
- Cross-session cell matching by registration (`identity/`).
- Behaviour files on sessions: the schema has them; nothing adds them yet.
- Opening a single `.npz` export outside a project.
