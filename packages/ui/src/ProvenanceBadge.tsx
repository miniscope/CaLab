import type { JSX } from 'solid-js';

/** The kind of place a value comes from, read off its source tag. */
export type ProvenanceKind =
  | 'default'
  | 'preset'
  | 'detected'
  | 'assumed'
  | 'project'
  | 'step'
  | 'session'
  | 'file'
  | 'url'
  | 'edited'
  | 'other';

/**
 * The kind of a source tag: `default`, `ui` (edited here), `file:<name>`, `preset:<id>`,
 * `detected:<id>` (read from the data),
 * `assumed:<id>` (no value given: a stand-in),
 * `project`, `step`, `stream` (a session's own value), `url`; any other tag is `other`.
 */
export function provenanceKind(tag: string): ProvenanceKind {
  if (tag === 'default') return 'default';
  if (tag === 'ui') return 'edited';
  if (tag.startsWith('file:')) return 'file';
  if (tag.startsWith('preset:')) return 'preset';
  if (tag.startsWith('detected:')) return 'detected';
  if (tag.startsWith('assumed:')) return 'assumed';
  if (tag === 'stream') return 'session';
  if (tag === 'project' || tag === 'step' || tag === 'url') return tag;
  return 'other';
}

/** The short label of a source tag: `file`, `preset`, `set` (edited here), else the tag itself. */
export function provenanceLabel(tag: string): string {
  if (tag.startsWith('file:')) return 'file';
  if (tag.startsWith('preset:')) return 'preset';
  if (tag.startsWith('detected:')) return 'detected';
  if (tag.startsWith('assumed:')) return 'assumed';
  if (tag === 'ui') return 'set';
  return tag;
}

const TITLES: Record<string, string> = {
  ui: 'Set here',
  project: "From the project's defaults",
  step: 'From the plan step',
  stream: "This session's own value",
  url: 'From the page address',
};

/** One sentence on where a source tag's value comes from, in words every app can show. */
export function provenanceTitle(tag: string): string {
  if (tag.startsWith('file:')) return `From the config file ${tag.slice(5)}`;
  if (tag.startsWith('preset:')) return `From the preset ${tag.slice(7)}`;
  if (tag.startsWith('detected:')) return `From what the data names (${tag.slice(9)})`;
  if (tag.startsWith('assumed:')) return `Assumed (${tag.slice(8)}): nothing names it`;
  return TITLES[tag] ?? tag;
}

export interface ProvenanceBadgeProps {
  /** The source tag of the value (`default` renders nothing). */
  source: string;
  /** The words in the chip (default `provenanceLabel`). */
  label?: string;
  /** The tooltip: the full source in the app's words (default `provenanceTitle`). */
  title?: string;
  testid?: string;
}

/**
 * Where a value that is not at its default comes from, as a small neutral chip: a mark whose
 * shape tells the kinds apart (an edit made here is a filled dot, a value carried in from a
 * preset, a file or the project is a ring) and a short label. Neutral ink only: it is neither
 * a status nor a selection.
 */
export function ProvenanceBadge(p: ProvenanceBadgeProps): JSX.Element {
  return (
    <span
      class="provenance"
      data-kind={provenanceKind(p.source)}
      title={p.title ?? provenanceTitle(p.source)}
      data-testid={p.testid}
    >
      <span class="provenance__mark" aria-hidden="true" />
      <span class="provenance__label">{p.label ?? provenanceLabel(p.source)}</span>
    </span>
  );
}
