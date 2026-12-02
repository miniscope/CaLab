/**
 * `@calab/project`: the project data model every CaLab app uses. One project is one animal: its
 * sessions and streams, a plan of app runs, and every run's files under one project folder.
 * It owns the file formats (`calab-project.json`, `calab-run.json`, `calab-index.json`,
 * `calab-config`, cell-match files, `calab-cohort.json`, the `calab-behavior` artifact), their schemas, reading and checked writing, the folder I/O,
 * the index, the plan and links. Each app declares its params, step kinds and artifacts with
 * `registerApp` (`apps.ts`). The model is described in `packages/project/README.md`.
 */
export * from './formats.ts';
export * from './files.ts';
export * from './model.ts';
export * from './run-index.ts';
export * from './plan.ts';
export * from './links.ts';
export * from './apps.ts';
export * from './dir.ts';
export * from './run-sink.ts';
export * from './project-io.ts';
export * from './open-project.ts';
export * from './config-file.ts';
export * from './cell-match.ts';
export * from './cohort.ts';
export * from './behavior.ts';
export { validate, describeErrors, type SchemaError, type SchemaNode } from './json-schema.ts';
export type * from './generated/files';
export * from './memory-dir.ts';
