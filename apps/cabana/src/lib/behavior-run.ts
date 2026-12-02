/**
 * The run file of a behaviour import (app `behavior`, step kind `import`): which session files it
 * read, the choices the files left open, and the session's `calab-behavior` artifact it wrote.
 * Pure: nothing here touches a file (`behavior-import.ts` writes it).
 */
import type { BehaviorFile, RunFile } from '@calab/project';
import {
  BEHAVIOR_APP,
  BEHAVIOR_ARTIFACT,
  BEHAVIOR_ARTIFACT_FILE,
  BEHAVIOR_PARAMS_SCHEMA_NAME,
  BEHAVIOR_PARAMS_VERSION,
} from './app-ids.ts';

/** The choices an import was made with (`null`: the files did not need the answer). */
export interface BehaviorImportChoices {
  position_units: 'px' | 'cm' | null;
  event_clock: 'camera' | 'neural' | null;
  camera_timestamps: string | null;
}

/** What `behaviorRunFile` takes. */
export interface BehaviorRunInput {
  project: string;
  doc: BehaviorFile;
  choices: BehaviorImportChoices;
  warnings: readonly string[];
  /** When the import started, ISO time. */
  started: string;
  appVersion: string;
}

/** The artifact's path below the run folder for session `session`. */
export function behaviorArtifactPath(session: string): string {
  return `${session}/${BEHAVIOR_ARTIFACT_FILE}`;
}

/** The run file of an import `id` that wrote its artifact at `now`. */
export function behaviorRunFile(id: string, input: BehaviorRunInput, now: Date): RunFile {
  const t = now.toISOString();
  const { doc } = input;
  return {
    format: 'calab-run',
    version: 2,
    run: {
      id,
      app: BEHAVIOR_APP,
      app_version: input.appVersion,
      engine_version: null,
      git_commit: null,
      project: input.project,
      plan: null,
      status: 'finished',
      stopped: null,
      created: input.started,
      updated: t,
    },
    inputs: doc.sources.map((s) => ({
      role: s.role,
      stream: null,
      path: s.path,
      bytes: s.bytes,
      sha256: s.sha256,
    })),
    links: [],
    config: {
      schema: BEHAVIOR_PARAMS_SCHEMA_NAME,
      params_version: BEHAVIOR_PARAMS_VERSION,
      requested: { ...input.choices },
      sources: Object.fromEntries(
        Object.entries(input.choices)
          .filter(([, v]) => v !== null)
          .map(([k]) => [`/${k}`, 'ui']),
      ),
      ignored: [],
      resolved: { ...input.choices },
      fingerprint: null,
    },
    derived: {},
    frame: null,
    stages: [],
    results: [
      {
        scope: 'session',
        stream: null,
        sessions: [doc.session],
        status: 'written',
        artifact: BEHAVIOR_ARTIFACT,
        path: behaviorArtifactPath(doc.session),
        id_space: null,
        created: t,
      },
    ],
    record: { warnings: [...input.warnings] },
  };
}
