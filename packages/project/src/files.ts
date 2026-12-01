/**
 * Reading, checking and writing the CaLab files as text. A read never guesses: a file of another
 * format, of another version (older or newer) or that breaks its schema comes back as a refusal
 * with the reason. There are no migrations: a file is read only at this build's version.
 */
import { errMsg, parseJsonWithComments } from '@calab/core';
import type {
  CellMatchFile,
  CohortFile,
  ConfigFile,
  IndexFile,
  ProjectFile,
  RunFile,
} from './generated/files';
import { FORMATS, VERSIONS, fileLabel, type FileKind } from './formats.ts';
import { describeErrors, validate, type SchemaError, type SchemaNode } from './json-schema.ts';
import projectSchema from './schema/calab-project.schema.json';
import runSchema from './schema/calab-run.schema.json';
import indexSchema from './schema/calab-index.schema.json';
import configSchema from './schema/calab-config.schema.json';
import cellMatchSchema from './schema/calab-cell-match.schema.json';
import cohortSchema from './schema/calab-cohort.schema.json';

/** The JSON Schema of each file. */
export const SCHEMAS: Record<FileKind, SchemaNode> = {
  project: projectSchema as SchemaNode,
  run: runSchema as SchemaNode,
  index: indexSchema as SchemaNode,
  config: configSchema as SchemaNode,
  'cell-match': cellMatchSchema as SchemaNode,
  cohort: cohortSchema as SchemaNode,
};

/** The document type of each file kind. */
export interface FileDocs {
  project: ProjectFile;
  run: RunFile;
  index: IndexFile;
  config: ConfigFile;
  'cell-match': CellMatchFile;
  cohort: CohortFile;
}

/** Why a file was not read. */
export type RefusalReason = 'json' | 'other-format' | 'older' | 'newer' | 'invalid';

export type ReadResult<T> =
  { ok: true; value: T } | { ok: false; reason: RefusalReason; error: string };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Where a result's (or a current pick's) `scope`, `stream` and `sessions` disagree: a `stream`
 * target names a stream and no sessions, a `session` target one session, a `sessions` target
 * two or more, a `project` target neither. JSON Schema can say this only as a union of whole
 * result shapes, which the generated types cannot carry, so it is checked here.
 */
export function targetErrors(target: unknown, pointer: string): SchemaError[] {
  if (!isObj(target)) return [];
  const { scope, stream, sessions } = target;
  if (!Array.isArray(sessions)) return [];
  const n = sessions.length;
  const ok =
    scope === 'stream'
      ? typeof stream === 'string' && n === 0
      : scope === 'session'
        ? stream === null && n === 1
        : scope === 'sessions'
          ? stream === null && n >= 2
          : scope === 'project'
            ? stream === null && n === 0
            : true;
  if (ok) return [];
  const want: Record<string, string> = {
    stream: 'a stream ref and no sessions',
    session: 'stream null and exactly one session',
    sessions: 'stream null and two or more sessions',
    project: 'stream null and no sessions',
  };
  return [{ pointer, message: `scope ${String(scope)} needs ${want[String(scope)]}` }];
}

/** The `scope`-bearing lists of each file kind: the results and the current picks. */
const TARGET_LISTS: Partial<Record<FileKind, string>> = {
  run: 'results',
  index: 'results',
  project: 'current',
};

/** The schema errors of a document of `kind` (empty: valid), with `targetErrors`. */
export function checkFile(kind: FileKind, doc: unknown): SchemaError[] {
  const errors = validate(SCHEMAS[kind], doc);
  const list = TARGET_LISTS[kind];
  if (errors.length > 0 || !list || !isObj(doc) || !Array.isArray(doc[list])) return errors;
  return (doc[list] as unknown[]).flatMap((t, i) => targetErrors(t, `/${list}/${i}`));
}

/** Read a parsed document of `kind`. */
export function readDoc<K extends FileKind>(kind: K, json: unknown): ReadResult<FileDocs[K]> {
  const name = fileLabel(kind);
  if (!isObj(json)) return { ok: false, reason: 'invalid', error: `${name} is not a JSON object` };
  if (json.format !== FORMATS[kind])
    return {
      ok: false,
      reason: 'other-format',
      error: `not a ${FORMATS[kind]} file (format ${JSON.stringify(json.format ?? null)})`,
    };
  const v = json.version;
  const want = VERSIONS[kind];
  if (typeof v !== 'number' || !Number.isInteger(v))
    return { ok: false, reason: 'invalid', error: `${name} has no version` };
  if (v < want)
    return {
      ok: false,
      reason: 'older',
      error: `${name} is version ${v}, made by an older CaLab; this build reads version ${want} only. Run again to make it anew.`,
    };
  if (v > want)
    return {
      ok: false,
      reason: 'newer',
      error: `${name} is version ${v}, newer than this build's ${want}`,
    };
  const errors = checkFile(kind, json);
  if (errors.length > 0)
    return { ok: false, reason: 'invalid', error: `${name}: ${describeErrors(errors)}` };
  return { ok: true, value: json as unknown as FileDocs[K] };
}

/** Read the text of a file of `kind` (`//` and block comments are accepted). */
export function readText<K extends FileKind>(kind: K, text: string): ReadResult<FileDocs[K]> {
  let json: unknown;
  try {
    json = parseJsonWithComments(text);
  } catch (err) {
    return {
      ok: false,
      reason: 'json',
      error: `${fileLabel(kind)} is not valid JSON (${errMsg(err)})`,
    };
  }
  return readDoc(kind, json);
}

export const readProjectFile = (text: string) => readText('project', text);
export const readRunFile = (text: string) => readText('run', text);
export const readIndexFile = (text: string) => readText('index', text);
export const readCohortFile = (text: string) => readText('cohort', text);
export const readCellMatchFile = (text: string) => readText('cell-match', text);

/**
 * The text of a document of `kind`: checked against its schema (a broken document is a bug in
 * the writer and throws), 2-space JSON with a final newline.
 */
export function fileText<K extends FileKind>(kind: K, doc: FileDocs[K]): string {
  const errors = checkFile(kind, doc);
  if (errors.length > 0)
    throw new Error(`Refusing to write ${fileLabel(kind)}: ${describeErrors(errors)}`);
  return `${JSON.stringify(doc, null, 2)}\n`;
}
