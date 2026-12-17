/**
 * Reading a folder laid out for CaBaNA (the Python framework and its GUI) into the sessions this
 * app analyses. Pure: it takes the folder's file paths and a reader of text files, and reads
 * neither arrays nor tables (`cabana-folder-data.ts` does).
 *
 * A session is one of:
 * - a folder with a session config: a YAML mapping with `neural.file`, the layout
 *   `cabana.loaders.load_session_dir` reads (`experiment.yaml`, `session.yaml` or `config.yaml`);
 * - a CaBaNA project folder: `project.yaml` and `experiment.yaml` (the session config), with the
 *   data files `project.yaml` lists (their copies in `data/`, else a file of the same name);
 * - a folder without a config whose files CaBaNA's names match (deconvolved events, neural time
 *   stamps).
 * Files the config does not name are matched by name, as CaBaNA's GUI does, for the behavior
 * inputs the config leaves empty.
 */
import { parse } from 'yaml';
import { fromProcessing } from './cabana-processing.ts';
import type { QcRecord } from './qc-record.ts';

/** A file of the opened folder; `path` is relative to it. */
export interface FolderFile {
  path: string;
}

/** One epoch file: a set of bouts (`label, start_s, stop_s` on the session clock). */
export interface CabanaEpochFile {
  /** The set's name: the config's key, else the file name without extension. */
  name: string;
  path: string;
  exclusive: boolean;
}

/** The neural input of a session. */
export interface CabanaNeural {
  /** A 2-D `.npy`. */
  path: string;
  /** How the matrix lies on disk; the app always holds cells x frames. */
  orientation: 'cells_x_frames' | 'frames_x_cells';
  /** `neural.kind`: what the values are (`deconvolved`, `denoised`, ...). */
  kind: string;
  /** A Miniscope time-stamp file of the neural frames, or null when `fs` gives the times. */
  timestamps: string | null;
  /** Frames per second when there is no time-stamp file, Hz. */
  fs: number | null;
}

/** The behavior files of a session, all optional. */
export interface CabanaBehaviorFiles {
  /** The behavior camera's Miniscope time-stamp file. */
  timestamps: string | null;
  /** `lostValue`: both coordinates of a lost row (`missing_value`, default -1; null = none). */
  position: { path: string; units: 'cm' | 'px'; lostValue: number | null } | null;
  epochs: CabanaEpochFile[];
  /** Time-marker files (`label, time_s` on the session clock). */
  markers: { name: string; path: string }[];
  frameLabels: string | null;
}

/** One CaBaNA session found in the folder. */
export interface CabanaSession {
  /** The session's folder relative to the opened folder; `.` is the folder itself. */
  id: string;
  /** The config's `name`, else the folder's name. */
  label: string;
  /** The session config read, or null for a folder matched by file names. */
  config: string | null;
  /** True for a CaBaNA project folder (`project.yaml`). */
  project: boolean;
  /** Null when the config names a neural file the folder does not hold (see `notes`). */
  neural: CabanaNeural | null;
  /** `footprints.npy` (cells x height x width), or null. */
  footprints: string | null;
  behavior: CabanaBehaviorFiles;
  /** The settings the config fixes, as a partial CaBaNA params object. */
  settings: Record<string, unknown>;
  /** What was found but is not read, and what was assumed. */
  notes: string[];
  /** A CaBaNA project's QC review, from its `processing.yaml`. */
  qc?: QcRecord;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.');
const stem = (p: string): string => baseName(p).replace(/\.[^.]+$/, '');

/** `rel` (a config's path, relative to the config) as a path relative to the opened folder. */
function joinPath(dir: string, rel: string): string {
  const parts = dir === '.' ? [] : dir.split('/');
  for (const p of rel.split(/[\\/]/)) {
    if (p === '' || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return parts.length ? parts.join('/') : '.';
}

/** CaBaNA's file-name rules (`slots.ts` of its GUI), tested in this order. */
const SLOT_RULES: [Slot, RegExp][] = [
  ['neural_timestamps', /neural.*timestamp/i],
  ['neural_deconvolved', /deconv(?!.*filtered)/i],
  ['neural_denoised', /denois/i],
  ['neural_raw', /raw/i],
  ['footprints', /footprint|spatial/i],
  ['behavior_timestamps', /behavior.*timestamp/i],
  ['position', /^position/i],
  ['head_orientation', /head.?orientation/i],
  ['zone_annotations', /zone/i],
  ['behavior_annotations', /annotation|investigat/i],
  ['time_markers', /marker|(^|[^a-z])ttl([^a-z]|$)/i],
  ['frame_labels', /frame.?label/i],
];
type Slot =
  | 'neural_timestamps'
  | 'neural_deconvolved'
  | 'neural_denoised'
  | 'neural_raw'
  | 'footprints'
  | 'behavior_timestamps'
  | 'position'
  | 'head_orientation'
  | 'zone_annotations'
  | 'behavior_annotations'
  | 'time_markers'
  | 'frame_labels';

const ARRAY = /\.npy$/i;
const TABLE = /\.(csv|tsv|txt)$/i;
const NEURAL_SLOTS: Slot[] = ['neural_deconvolved', 'neural_denoised', 'neural_raw', 'footprints'];

/** The slot a file's name matches, or null. Arrays fill neural slots, tables the others. */
export function matchSlot(name: string): Slot | null {
  const hit = SLOT_RULES.find(([, re]) => re.test(name))?.[0] ?? null;
  if (!hit) return null;
  return NEURAL_SLOTS.includes(hit) === ARRAY.test(name) && (ARRAY.test(name) || TABLE.test(name))
    ? hit
    : null;
}

/** Config names in order of preference when a folder holds several. */
const CONFIG_ORDER = ['experiment.yaml', 'session.yaml', 'config.yaml'];
const isYaml = (p: string) => /\.ya?ml$/i.test(p);

/** A parsed YAML mapping, or null when the text is not one. */
function parseYaml(text: string): Obj | null {
  try {
    const v: unknown = parse(text);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** True when `cfg` is a framework session config (it names its neural file). */
export const isSessionConfig = (cfg: Obj | null): cfg is Obj =>
  !!cfg && isObj(cfg.neural) && !!str(cfg.neural.file);

/** The CaBaNA params a session config fixes (see the design note in the PR). */
export function settingsFromConfig(cfg: Obj): Record<string, unknown> {
  const pre: Obj = {};
  const beh = isObj(cfg.behavior) ? cfg.behavior : {};
  if (isObj(beh.clock)) {
    const clock: Obj = {};
    if (num(beh.clock.offset_s) !== undefined) clock.offset_s = num(beh.clock.offset_s);
    if (num(beh.clock.scale) !== undefined) clock.scale = num(beh.clock.scale);
    if (Object.keys(clock).length) pre.clock = clock;
  }
  const gap = isObj(beh.position) ? num(beh.position.max_gap_s) : undefined;
  if (gap !== undefined) pre.tracking = { max_gap_s: gap };
  const arena = isObj(cfg.arena) ? cfg.arena : null;
  const size = arena && Array.isArray(arena.size) ? arena.size.map(num) : [];
  if (arena && (arena.units ?? 'cm') === 'cm' && size.length === 2 && size.every((v) => v)) {
    const [w, h] = size as number[];
    const a: Obj = { width_cm: w, height_cm: h };
    if (isObj(cfg.metadata) && cfg.metadata.y_increases === 'down')
      Object.assign(a, { flip_y: true, offset_y_cm: h });
    pre.arena = a;
  }
  const bouts = boutsFromConfig(beh);
  if (bouts) pre.bouts = bouts;
  return Object.keys(pre).length ? { preprocess: pre } : {};
}

/**
 * The epoch files' `merge_gap_s` and `min_duration_s` as `preprocess.bouts`, which applies to every
 * file. Unset when no file sets them or when the files disagree (`boutsDisagree` notes that).
 */
function boutsFromConfig(beh: Obj): { merge_gap_s: number; min_bout_s: number } | null {
  const files = isObj(beh.epochs) ? Object.values(beh.epochs).filter(isObj) : [];
  const one = (key: string) => {
    const values = new Set(files.map((e) => num(e[key]) ?? 0));
    return values.size === 1 ? [...values][0] : null;
  };
  const merge = one('merge_gap_s');
  const min = one('min_duration_s');
  if (merge === null || min === null || !(merge > 0 || min > 0)) return null;
  return { merge_gap_s: merge, min_bout_s: min };
}

/** True when the epoch files set different `merge_gap_s` or `min_duration_s`. */
const boutsDisagree = (beh: Obj): boolean =>
  !boutsFromConfig(beh) &&
  isObj(beh.epochs) &&
  Object.values(beh.epochs).some(
    (e) => isObj(e) && ((num(e.merge_gap_s) ?? 0) > 0 || (num(e.min_duration_s) ?? 0) > 0),
  );

/** Where the files a config names are: a project's data entries first, then beside the config. */
type Locate = (name: string) => string | null;

/** The session a config describes. */
function fromConfig(
  dir: string,
  configPath: string,
  cfg: Obj,
  locate: Locate,
  unclaimed: string[],
  project: boolean,
): CabanaSession {
  const notes: string[] = [];
  const neuralCfg = cfg.neural as Obj;
  const at = (v: unknown, what: string): string | null => {
    const name = str(v);
    if (!name) return null;
    const p = locate(name);
    if (!p) notes.push(`${what} ${name} is not in the folder.`);
    return p;
  };
  const neuralPath = at(neuralCfg.file, 'The neural file');
  let neural: CabanaNeural | null = null;
  if (neuralPath && !ARRAY.test(neuralPath))
    notes.push(`${baseName(neuralPath)}: only .npy neural files are read.`);
  else if (neuralPath) {
    const timestamps = at(neuralCfg.timestamps, 'The neural time-stamp file');
    const fs = num(neuralCfg.fs) ?? null;
    if (!timestamps && !fs) notes.push('The config gives neither neural.timestamps nor neural.fs.');
    else
      neural = {
        path: neuralPath,
        orientation:
          neuralCfg.orientation === 'frames_x_cells' ? 'frames_x_cells' : 'cells_x_frames',
        kind: str(neuralCfg.kind) ?? 'deconvolved',
        timestamps,
        fs,
      };
  }
  if (neuralCfg.key !== undefined || neuralCfg.cell_ids !== undefined)
    notes.push('neural.key and neural.cell_ids are not read: cell ids are row numbers.');
  if (isObj(neuralCfg.alternatives) && Object.keys(neuralCfg.alternatives).length)
    notes.push(
      `Only neural.file (${neuralCfg.kind ?? 'deconvolved'}) is read; the alternatives (${Object.keys(neuralCfg.alternatives).join(', ')}) are not.`,
    );

  const beh = isObj(cfg.behavior) ? cfg.behavior : {};
  const position = isObj(beh.position) ? beh.position : null;
  const units = position?.units ?? 'cm';
  const epochs: CabanaEpochFile[] = [];
  if (isObj(beh.epochs))
    for (const [name, e] of Object.entries(beh.epochs)) {
      const path = isObj(e) ? at(e.file, `Epoch file "${name}"`) : null;
      if (!isObj(e) || !path) continue;
      epochs.push({
        name,
        path,
        exclusive: e.exclusive === true,
      });
    }
  const groups = (v: unknown, what: string) =>
    isObj(v)
      ? Object.entries(v).flatMap(([name, g]) => {
          const path = isObj(g) ? at(g.file, `${what} "${name}"`) : null;
          return path ? [{ name, path }] : [];
        })
      : [];
  const behavior: CabanaBehaviorFiles = {
    timestamps: at(beh.timestamps, 'The behavior time-stamp file'),
    position: null,
    epochs,
    markers: groups(beh.markers, 'Marker file'),
    frameLabels: groups(beh.frame_labels, 'Frame-label file')[0]?.path ?? null,
  };
  const positionPath = position ? at(position.file, 'The position file') : null;
  if (positionPath) {
    const mv = (position as Obj).missing_value;
    const lostValue = mv === undefined ? -1 : mv === null ? null : (num(mv) ?? -1);
    if (mv !== undefined && mv !== null && num(mv) === undefined)
      notes.push(`behavior.position.missing_value "${String(mv)}" is not a number: -1 is used.`);
    if (units === 'cm' || units === 'px')
      behavior.position = { path: positionPath, units, lostValue };
    else notes.push(`behavior.position.units "${String(units)}" is not cm or px: not read.`);
  }
  if (beh.clock !== undefined && !behavior.timestamps)
    notes.push('behavior.clock is set but there is no behavior time-stamp file.');
  for (const k of ['head_orientation', 'signals'])
    if (beh[k] !== undefined) notes.push(`behavior.${k} is not read.`);
  if (isObj(cfg.arena) && (cfg.arena.zones !== undefined || cfg.arena.enclosures !== undefined))
    notes.push('Arena zones and enclosures are not read as geometry.');
  if (isObj(cfg.arena) && (cfg.arena.units ?? 'cm') !== 'cm')
    notes.push(`arena.units "${String(cfg.arena.units)}" is not cm: the arena size is not read.`);
  if (isObj(cfg.behavior) && boutsDisagree(cfg.behavior))
    notes.push(
      'The epoch files set different merge_gap_s or min_duration_s; bouts are not merged or removed. One setting applies to every file: set it in Behavior checks.',
    );

  const session: CabanaSession = {
    id: dir,
    label: str(cfg.name) ?? (dir === '.' ? '.' : baseName(dir)),
    config: configPath,
    project,
    neural,
    footprints: null,
    behavior,
    settings: settingsFromConfig(cfg),
    notes,
  };
  fillByName(session, unclaimed);
  return session;
}

/** Give the inputs still empty the files whose names match them; note the rest. */
function fillByName(s: CabanaSession, files: string[]): void {
  const b = s.behavior;
  const named = new Set([
    s.neural?.path,
    s.neural?.timestamps,
    b.timestamps,
    b.position?.path,
    b.frameLabels,
    ...b.epochs.map((e) => e.path),
    ...b.markers.map((m) => m.path),
  ]);
  const noEpochs = b.epochs.length === 0;
  for (const path of files) {
    const slot = matchSlot(baseName(path));
    // A frame-label file the config names as position also gives the frame labels.
    if (named.has(path) && !(slot === 'frame_labels' && path === b.position?.path)) continue;
    if (slot === 'footprints' && !s.footprints) s.footprints = path;
    else if (slot === 'behavior_timestamps' && !b.timestamps) b.timestamps = path;
    else if (slot === 'position' && !b.position) {
      b.position = { path, units: 'cm', lostValue: -1 };
      s.notes.push(`${baseName(path)}: positions are read as cm (CaBaNA's default).`);
    } else if (slot === 'time_markers' && b.markers.length === 0)
      b.markers.push({ name: stem(path), path });
    else if (slot === 'frame_labels' && !b.frameLabels) b.frameLabels = path;
    else if ((slot === 'zone_annotations' || slot === 'behavior_annotations') && noEpochs)
      b.epochs.push({
        name: stem(path),
        path,
        exclusive: slot === 'zone_annotations',
      });
    else if (slot === 'head_orientation') s.notes.push(`${baseName(path)} is not read.`);
  }
}

/** The session of a folder without a config, or null when its files are not CaBaNA's. */
function fromNames(dir: string, files: string[]): CabanaSession | null {
  const of = (slot: Slot) => files.find((p) => matchSlot(baseName(p)) === slot) ?? null;
  const events = of('neural_deconvolved');
  const timestamps = of('neural_timestamps');
  if (!events || !timestamps) return null;
  const s: CabanaSession = {
    id: dir,
    label: dir === '.' ? '.' : baseName(dir),
    config: null,
    project: false,
    neural: {
      path: events,
      orientation: 'cells_x_frames',
      kind: 'deconvolved',
      timestamps,
      fs: null,
    },
    footprints: null,
    behavior: { timestamps: null, position: null, epochs: [], markers: [], frameLabels: null },
    settings: {},
    notes: [
      'No session config: files were matched by name, epochs and markers on the neural clock.',
    ],
  };
  fillByName(s, files);
  return s;
}

/** Folders of a CaBaNA project that hold no session of their own. */
const PROJECT_PARTS = ['data', 'runs', 'history', 'processed'];

/**
 * The CaBaNA sessions in a folder, by folder path; empty when it holds none. `readText` reads a
 * file by its path relative to the folder.
 */
export async function findCabanaSessions(
  files: readonly FolderFile[],
  readText: (path: string) => Promise<string>,
): Promise<CabanaSession[]> {
  const byDir = new Map<string, string[]>();
  for (const f of files) byDir.set(dirOf(f.path), [...(byDir.get(dirOf(f.path)) ?? []), f.path]);
  const all = new Set(files.map((f) => f.path));
  const projects = new Set<string>();
  const out: CabanaSession[] = [];
  for (const dir of [...byDir.keys()].sort()) {
    const inDir = byDir.get(dir) as string[];
    const at = (name: string) => (dir === '.' ? name : `${dir}/${name}`);
    const parent = dirOf(dir);
    if (dir !== '.' && projects.has(parent) && PROJECT_PARTS.includes(baseName(dir))) continue;
    const besideConfig: Locate = (name) => {
      const p = joinPath(dir, name);
      return all.has(p) ? p : null;
    };
    if (all.has(at('project.yaml')) && all.has(at('experiment.yaml'))) {
      const meta = parseYaml(await readText(at('project.yaml')));
      const cfg = parseYaml(await readText(at('experiment.yaml')));
      if (meta && isSessionConfig(cfg)) {
        projects.add(dir);
        const { locate, notes } = projectData(dir, meta, all);
        const s = fromConfig(
          dir,
          at('experiment.yaml'),
          cfg,
          (n) => locate(n) ?? besideConfig(n),
          [...inDir, ...[...all].filter((p) => p.startsWith(at('data/')))],
          true,
        );
        s.label = str(meta.name) ?? s.label;
        s.notes.push(...notes, ...projectNotes(dir, all));
        if (all.has(at('processing.yaml'))) {
          const proc = fromProcessing(parseYaml(await readText(at('processing.yaml'))));
          s.settings = mergeSettings(s.settings, proc.settings);
          s.qc = proc.record;
          s.notes.push(...proc.notes);
        }
        out.push(s);
        continue;
      }
    }
    const configs = inDir
      .filter(isYaml)
      .sort((a, b) => rank(baseName(a)) - rank(baseName(b)) || (a < b ? -1 : 1));
    let found: CabanaSession | null = null;
    for (const c of configs) {
      const cfg = parseYaml(await readText(c));
      if (isSessionConfig(cfg)) {
        found = fromConfig(dir, c, cfg, besideConfig, inDir, false);
        break;
      }
    }
    found ??= fromNames(dir, inDir);
    if (found) out.push(found);
  }
  return out;
}

const rank = (name: string): number => {
  const i = CONFIG_ORDER.indexOf(name.toLowerCase());
  return i < 0 ? CONFIG_ORDER.length : i;
};

/**
 * Where a project's data files are: each `data:` entry's copy (`copied`, below the project), else
 * a file of the same name below the project folder. Keyed by the original file name, which is
 * what `experiment.yaml` names.
 */
function projectData(
  dir: string,
  meta: Obj,
  all: ReadonlySet<string>,
): { locate: Locate; notes: string[] } {
  const prefix = dir === '.' ? '' : `${dir}/`;
  const below = [...all].filter((p) => p.startsWith(prefix));
  const byName = new Map<string, string>();
  const notes: string[] = [];
  for (const e of Array.isArray(meta.data) ? meta.data : []) {
    if (!isObj(e)) continue;
    const original = str(e.path);
    const copied = str(e.copied);
    const name = original ? baseName(original.replace(/\\/g, '/')) : null;
    if (!name) continue;
    const copy = copied ? `${prefix}${copied}` : null;
    const found = copy && all.has(copy) ? copy : (below.find((p) => baseName(p) === name) ?? null);
    if (found) byName.set(name, found);
    else
      notes.push(
        `${name} is outside the folder (${original}): copy it into the folder to read it.`,
      );
  }
  return { locate: (n) => byName.get(baseName(n)) ?? null, notes };
}

/** `a` with `b` laid over it, mappings merged key by key. */
function mergeSettings(a: Obj, b: Obj): Obj {
  const out: Obj = { ...a };
  for (const [k, v] of Object.entries(b))
    out[k] = isObj(v) && isObj(out[k]) ? mergeSettings(out[k] as Obj, v) : v;
  return out;
}

/** What a project folder holds that this app does not read. */
function projectNotes(dir: string, all: ReadonlySet<string>): string[] {
  const at = (name: string) => (dir === '.' ? name : `${dir}/${name}`);
  const out: string[] = [];
  if (all.has(at('analysis.yaml'))) out.push('analysis.yaml is not read: settings are this app’s.');
  if ([...all].some((p) => p.startsWith(at('runs/')))) out.push('CaBaNA’s own runs/ are not read.');
  return out;
}

/** The settings a config fixes, in words for Data setup ("arena 40 × 40 cm, ..."); `none` when empty. */
export function describeSettings(settings: Record<string, unknown>): string {
  const pre = (isObj(settings.preprocess) ? settings.preprocess : {}) as Obj;
  const out: string[] = [];
  const arena = isObj(pre.arena) ? pre.arena : null;
  if (arena)
    out.push(`arena ${arena.width_cm} × ${arena.height_cm} cm${arena.flip_y ? ', y down' : ''}`);
  const clock = isObj(pre.clock) ? pre.clock : null;
  if (clock) out.push(`camera clock offset ${clock.offset_s ?? 0} s, scale ${clock.scale ?? 1}`);
  const tracking = isObj(pre.tracking) ? pre.tracking : null;
  if (tracking) out.push(`longest gap bridged ${tracking.max_gap_s} s`);
  const bouts = isObj(pre.bouts) ? pre.bouts : null;
  if (bouts)
    out.push(
      `bouts merged closer than ${bouts.merge_gap_s} s, removed shorter than ${bouts.min_bout_s} s`,
    );
  return out.length ? out.join(', ') : 'none';
}
