# `@calab/project`: the CaLab project model

The **project** is one animal: its sessions, the streams and files recorded in
each, a plan of app runs, and every run's results, all under one project folder.
Every CaLab app (cala, CaDecon, CaBaNA, a behaviour import) reads and writes the
same files through this package. What cala shows and does with them is in
[`apps/cala/docs/projects.md`](../../apps/cala/docs/projects.md).

## Files

| File                   | Format             | Where                                       | What                                                          |
| ---------------------- | ------------------ | ------------------------------------------- | ------------------------------------------------------------- |
| `calab-project.json`   | `calab-project`    | `<project folder>/`                         | intent: subject, sessions, defaults, plan, current picks      |
| `calab-run.json`       | `calab-run`        | `<project folder>/runs/<run id>/`           | one run of one app: inputs, links, config, stages, results    |
| `calab-index.json`     | `calab-index`      | `<project folder>/`                         | cache of the run files and the stream scan; safe to delete    |
| `identity/m-NNNN.json` | `calab-cell-match` | `<project folder>/identity/`                | pairs of cell ids that are the same cell in two id spaces     |
| any name               | `calab-config`     | anywhere                                    | one app's partial params, movable between animals             |
| `calab-cohort.json`    | `calab-cohort`     | a folder above the animals' project folders | the animals of a cohort and their groups (designed, not used) |
| `calab-behavior.json`  | `calab-behavior`   | a behaviour run's folder                    | one session's behaviour; its arrays in `calab-behavior.npz`   |

Each file has a JSON Schema in `src/schema/`; the TypeScript types are generated
from them (`npm run gen:types -w @calab/project`, with a drift test). Every file
carries `format` and an integer `version` and is checked against its schema on
read and before it is written. **All files are version 2. A file of any other
version is refused, never migrated**: the reader says it was made by an older
(or newer) CaLab. In cala, a project file that cannot be read opens the project
read-only, and the file is never written over.

Objects are open: a key a schema does not list is kept, so an app can add its own
fields to a run's `inputs`, `links`, `stages` and `results` without a schema
change. What binds is the `required` lists and the enums.

## The project file

- `project`: `id` (`p-` and 8 hex digits), `name`, `subject` (`id`, `species`,
  `notes`), `created`, `updated`.
- `sessions[]`: `id` (the recording folder below the data root, `.` for the root),
  `start`, `label`, `streams[]` and `files[]`.
  - A **stream** is one device's video in a session: `id` (its folder), `role`
    (`miniscope`, `behavior-camera` or `live`), `frames`, `previous_ids` after a
    rename, per-app `overrides`. Its **ref** is `<session id>/<stream id>`.
  - A **session file** is any other file of the session (behaviour tracking,
    events, a lab's own timestamps): `path` (below the data root), `role`
    (`behavior-` and a kind: `behavior-position`, `behavior-events`, ...),
    `format` (the reader that reads it, or null), `bytes`, `sha256`, `stream`
    (the stream it was made from, e.g. a behaviour camera, or null), `added`.
- `defaults{<app>}`: `{params_version, params}`, the project's partial params of
  each app.
- `plan`: `id` and `steps[]`; a step is `id`, `app`, `kind`, `streams`, `params`,
  `links`, `status`, `runs`. A step's `kind` is one its app registers.
- `current[]`: results picked by hand, at most one per app and target:
  `{app, scope, stream, sessions, run}`. A target with no pick takes the app's
  newest result.
- `identity[]`: the cell-match files, by path.

A scan of the data folder updates the sessions (`reconcileStreams`) only for the
stream roles it looked for (cala's scan looks for Miniscopes and behaviour
cameras); a stream of another role is kept, never reported missing, and a
session's files and label are kept.

## The run file

One run of one app, written before the run starts and at each change, never
edited by hand. `run`, `inputs`, `links`, `config`, `stages` and `results` are
app-neutral; `derived`, `frame` and `record` belong to the app.

- `run`: `id` (`<local time>_<app>`, the run folder's name), `app`, versions,
  `project`, `plan` (`{id, step, kind}`), `status` (`planned`, `running`,
  `finished`, `stopped`), `stopped`, `created`, `updated`. A run file still
  `planned` or `running` when no page runs it reads as interrupted.
- `inputs[]`: what the run read that is not another run: a stream's video
  (`role` `video` or `live`, `stream`, frames, size, `fps`, `start_frame`) or a
  session file (`role` `behavior-*`, `stream: null`, `path`, `bytes`, `sha256`).
- `links[]`: typed edges to what earlier runs made. `role` is one of:

  | Role         | Points at                                         |
  | ------------ | ------------------------------------------------- |
  | `seed`       | cells a run starts from (cala)                    |
  | `library`    | a library applied as it is (cala Apply)           |
  | `traces`     | a cala run's traces                               |
  | `footprints` | a cala run's footprints                           |
  | `config`     | settings taken from a run                         |
  | `activity`   | a CaDecon run's activity                          |
  | `behavior`   | a behaviour import's artifact                     |
  | `results`    | an analysis run's results (e.g. read by a cohort) |

  A link names its target `run` and the target's result by `stream` (a stream
  result) or `sessions` (a session result), and `project` when the run is in
  another project (a cohort run). A link is **stale** when its target is no
  longer the current result of that app for that target (`staleLinks`).

- `config`: `schema`, `params_version`, `requested`, `sources` (pointer → layer),
  `ignored`, `resolved`, `fingerprint`.
- `results[]`: one per artifact. **Scope** says what it covers:

  | `scope`    | `stream`   | `sessions`              |
  | ---------- | ---------- | ----------------------- |
  | `stream`   | stream ref | `[]`                    |
  | `session`  | `null`     | one session id          |
  | `sessions` | `null`     | several session ids     |
  | `project`  | `null`     | `[]` (the whole animal) |

  Then `status` (`pending`, `written`, `skipped`, `failed`), `note`, `artifact`
  (the kind its app registers, e.g. `cala-export`), `path` (below the run folder;
  null until written), `id_space` (where its cell ids come from, `<app>:<run id>`;
  null for a result without cells), and app fields (`cells`, cala's
  `library_version`, `frame_range`, `boundary`, `created`). Scope is always read
  from `scope`, never from the shape of a string: a session id and a stream ref
  can be the same text.

## Apps: `registerApp`

Each app declares itself once (cala: `apps/cala/src/lib/cala-app.ts`):

```ts
registerApp({
  app: 'cala',
  params: { version, schemaName: 'cala-params', schema, dropped },
  stepKinds: ['separate', 'joint', 'apply'],
  artifacts: [{ name: 'cala-export', file: 'cala-export.npz', scope: 'stream' }],
});
```

- `params`: the app's params schema (the only place its defaults are written),
  and its layout version. `dropped` lists, per older version the app still
  reads, the fields that version had and this one does not (JSON pointers):
  such params are read without them (`paramsAtVersion`), after the version's optional `migrate`
  rewrite. Params of any other
  version are refused, never migrated.
- `stepKinds`: the plan-step kinds the app runs. `unknownStepKinds(plan)` names a
  step whose kind its app does not register; a step of an app this bundle did not
  register is kept as it is.
- `artifacts`: the files its runs write, with the scope of each.

| App       | Step kinds                            | Artifacts (scope)                      |
| --------- | ------------------------------------- | -------------------------------------- |
| cala      | `separate`, `joint`, `apply`          | `cala-export` (stream)                 |
| CaDecon   | `session`                             | `cadecon-activity` (stream)            |
| CaBaNA    | `session` (`across-sessions` planned) | `cabana-results` per session (planned) |
| behaviour | `import` (app id `behavior`)          | `calab-behavior` per session           |

The shared readers take the spec: `readConfigJson(json, name, spec)`,
`configText(spec, params, sources)`, `projectDefaults(project, spec)`.

## Config files

`calab-config`: `{format, version, app, params_version, note?, params, sources}`.
A config of one app is refused by another. A run file of the same app (its
`config.requested`, without the values its recording named, `detected:<id>`)
and a bare partial params object also read as a config. Comments are accepted
on read and never written.

## Behaviour: the `calab-behavior` artifact

One session's behaviour in two files (`src/behavior.ts`, schema `src/schema/calab-behavior.schema.json`,
its own `version`, 2): `calab-behavior.json` holds metadata, clocks, geometry, epochs, markers and
per-frame labels; `calab-behavior.npz` beside it holds the per-sample arrays (`<f8` for times,
coordinates and values with `NaN` for lost, `<i4` for frame numbers). The JSON names each array by its
npz key, lists every array with its dtype and shape in `arrays.entries`, and records the npz's SHA-256
in `arrays.sha256`; a side file that is missing or does not match is refused. Both files are read and
written checked, plus `behaviorProblems` for what a schema cannot say: every reference resolves, lengths
and shapes agree, times increase, a lost sample is lost in both coordinates, geometry is well formed.
Version 1 is refused (import the session's behaviour files again); there is no migration.

- `individuals`: the animals in view, one name for a single animal. `pose` has an individuals axis and
  `position` an `individual` index; no analysis uses more than the first.
- `clocks[]`: `{id, kind, stream}` with `kind` `neural` (the session's neural frames, at most one),
  `camera`, `daq`, `node`, `wall` or `media`. Every series names a clock id. A behaviour-only artifact
  has no `neural` clock.
- `sync[]`: `{from, to, method, offset_s, scale, residual_s, n_points}`: a `to` time is
  `scale × (t − offset_s)` of a `from` time `t` (the formula of CaBaNA's `preprocess.clock`). `method`
  is `shared` (one acquisition board), `ttl` (TTL or LED edges fitted), `fit` or `manual`.
- `camera`: the behaviour camera's frame numbers and times (seconds, its own clock, never shifted).
- `position`: the track analyses use: `clock`, `t_s`, `frames`, `x_px`/`y_px` as measured and
  `x_cm`/`y_cm` as calibrated (either pair may be absent, not both; stored unsmoothed), `confidence`.
- `pose`: `keypoints`, `skeleton`, `units`, `clock`, `t_s`, `frames`, `xy` (T × I × K × 2),
  `confidence` (T × I × K), `model`.
- `head_orientation`: the miniscope IMU's quaternion per sample.
- `arena`: the outline in cm and the pixel-to-cm calibration it came from (`scale` with `cm_per_px`, or a
  3 × 3 `homography`), with a `version` raised by every edit; `zones[]`: polygons or circles in cm,
  `kind` `zone` or `object`, an optional `exclusive_group`.
- `epochs[]`, `markers[]`: one set per file or scorer, each with its `clock`, `origin` (`manual`, `auto`,
  `imported`) and `scorer` for epochs; a bout's `start_s` and a marker's `time_s` are the onset, and an
  optional `emit_s` is when a live run could first know of it. Out-of-session, overlapping and very
  short epochs are kept.
- `frame_labels`: per-frame binary, categorical or signal columns on a clock; a frame the file lacks is
  unscored and a blank value is `null`, never 0. Kept in the JSON (categorical values are text).
- Every series and set carries `provenance`: `{run, method, params_fingerprint, causal, edited}`;
  `causal` is true when every value used only samples at or before its own time (what a live run would
  have produced).
- `sources[]`: the files it was made from, as registered on the session.

Nothing is aligned in the artifact. `clockToNeural(doc, clock)` says how a series reaches the neural
clock: identity on it, the artifact's sync when there is one, else unsynced. CaBaNA maps an unsynced
series with its `preprocess.clock` setting, and refuses a sync and a non-identity `preprocess.clock`
together.

`importBehavior(files, options)` recognises each file by its header (readers in `@calab/io`: Miniscope
`timeStamps.csv` and `headOrientation.csv`; `frame,x,y` or `time_s,x,y` position, with `-1,-1` for a lost
frame; `label,start_s,stop_s` epochs; `label,time_s` markers; per-frame labels), joins position frames to
the camera's time stamps by frame number, declares the `camera` and `neural` clocks its series use (with
no sync: a file does not say how they relate) and returns the artifact with warnings. It never assumes
what the files do not say: position units, the clock epochs and markers were scored on, and which of
several Miniscope-format time-stamp files is the camera's, are options and a missing answer is an
error. `registerBehaviorFiles` records the sources on the session (`role` `behavior-timestamps`,
`-position`, `-head-orientation`, `-epochs`, `-markers`, `-frame-labels`; `format` the reader).

## Cell identity

`id_space` names where a result's cell ids come from. Results in one id space
share cell ids (cala: a Joint chain's sessions; a CaDecon result made from a cala
result keeps the cala id space). A cell-match file pairs ids across two id
spaces: `method` (`seed`, the lineage of a seeded run; `registration`), `made_by`
(the run), `a`, `b`, `pairs` (`[id in a, id in b]`), `scores`.

## Cohorts (designed; built with CaBaNA's cross-animal statistics)

A cohort is the level above the animal. `calab-cohort.json` lists animal project
folders and labels each with its groups; listing a project never changes it, so
an animal project stays movable and can be in several cohorts.

```json
{
  "format": "calab-cohort",
  "version": 2,
  "cohort": {
    "id": "c-0a1b2c3d",
    "name": "place cells 2026",
    "notes": "",
    "created": "2026-12-01T09:00:00.000Z",
    "updated": "2026-12-01T09:00:00.000Z"
  },
  "factors": [{ "id": "genotype", "levels": ["WT", "KO"] }],
  "projects": [
    {
      "path": "mouse1/calab-project",
      "project": "p-7f3a9c21",
      "label": null,
      "groups": { "genotype": "WT" }
    }
  ]
}
```

- `path` is the animal's project folder, relative to the cohort file's folder and
  below it (a browser reaches only what is under a picked folder).
- `project` is the project's id as last read: a folder that now holds another
  project is reported rather than silently used.
- `groups` gives a level of every factor (`cohortIssues` names a missing or
  unknown one).
- A cohort's own runs go in `runs/` beside the file; their links to project runs
  carry `project`.

## Known limitations

- Renaming a session folder keeps its streams (matched by start time and frame
  count, the old id in `previous_ids`) but drops the session's registered files:
  a session file's `path` is not rewritten.
