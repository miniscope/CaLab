/**
 * "Start from footprints of…" on the setup page (the setup page's `seed` slot): a past result
 * of the project, or an export file, as the cells a run starts from (`lib/seed.ts`). The choice is
 * the params' `seed` block, so it is saved and loaded like every setting; the run file records
 * the link, and a seeded run writes the lineage match file.
 *
 * What it shows before the run: how many of the source's cells are taken (a bar of the whole), and
 * whether the source can be aligned (its mean image) and rebuilt exactly (its skirts). The
 * alignment itself is measured when the run starts, on its first frames; the run page shows it.
 */
import { createResource, createSignal, For, Show, type JSX } from 'solid-js';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { parseIds, shiftLabel, type SeedRequest, type SeedSelect } from '../lib/seed.ts';
import type { SeedReport } from '../workers/slow-types.ts';

/** A result a run can start from. */
export interface SeedCandidate {
  run: string;
  stream: string;
  cells: number | null;
  created: string;
}

/** What the picker learns by opening a source. */
export interface SeedInspection {
  cells: number;
  /** Cells that pass QC (null: the export has no QC). */
  qcPass: number | null;
  /** The source has a mean image to align the new session to. */
  reference: boolean;
  /** The source carries skirts (an exact rebuild). */
  skirts: boolean;
}

/** Where the picker's choices come from (App wires it to the project). */
export interface SeedPickerSource {
  /** The project's results, newest first. */
  results(): SeedCandidate[];
  /**
   * Why runs the project once saved are missing from `results` (null: none are). Results are
   * listed from the project folder's index; a run saved as a zip download is in no folder the
   * browser can read.
   */
  unlistedNote?(): string | null;
  /** A picked export file: kept under its name while the page is open; returns the name. */
  addFile(file: File): string;
  /** Open a source and count its cells. */
  inspect(from: SeedRequest['from']): Promise<SeedInspection>;
}

const SEED = '/seed/from';
const SELECT = '/seed/select';
const IDS = '/seed/ids';
const APPLY = '/seed/apply';

type From = SeedRequest['from'];

const keyOf = (f: From | null): string =>
  !f ? '' : f.file ? `file:${f.file}` : `run:${f.run ?? ''}|${f.stream ?? ''}`;

export function SeedPicker(props: {
  pipeline: PipelineStore;
  source: SeedPickerSource;
}): JSX.Element {
  const params = () => props.pipeline.params;
  const from = (): From | null => {
    const v = params().value(SEED) as Partial<From> | null | undefined;
    if (!v || (!v.run && !v.file)) return null;
    return { run: v.run ?? null, stream: v.stream ?? null, file: v.file ?? null };
  };
  const select = (): SeedSelect => (params().value(SELECT) as SeedSelect | undefined) ?? 'all';
  const apply = () => params().value(APPLY) === true;
  const ids = () => (params().value(IDS) as number[] | undefined) ?? [];
  const [idsText, setIdsText] = createSignal(ids().join(', '));
  const [inspected] = createResource(
    () => from() ?? undefined,
    (f) => props.source.inspect(f).catch((err: unknown) => ({ error: String(err) })),
  );
  const info = () => {
    const v = inspected();
    return v && !('error' in v) ? v : null;
  };
  const failed = () => {
    const v = inspected();
    return v && 'error' in v ? v.error.replace(/^Error: /, '') : null;
  };
  const taken = (): number | null => {
    const i = info();
    if (!i) return null;
    if (select() === 'qc_pass') return i.qcPass;
    if (select() === 'ids') return ids().length;
    return i.cells;
  };
  let fileInput: HTMLInputElement | undefined;

  function choose(key: string): void {
    if (key === '') {
      params().reset(SEED);
      params().reset(APPLY);
      return;
    }
    if (key === 'file') {
      fileInput?.click();
      return;
    }
    const r = props.source
      .results()
      .find((c) => keyOf({ run: c.run, stream: c.stream, file: null }) === key);
    if (r) params().set(SEED, { run: r.run, stream: r.stream, file: null });
  }

  return (
    <div class="cala-seed" data-testid="seed-picker">
      <label class="cala-seed__row">
        <span class="cala-seed__label">Start from</span>
        <select
          data-testid="seed-source"
          value={keyOf(from())}
          onChange={(e) => choose(e.currentTarget.value)}
        >
          <option value="">An empty library (find every cell)</option>
          <For each={props.source.results()}>
            {(c) => (
              <option value={keyOf({ run: c.run, stream: c.stream, file: null })}>
                {c.stream} · {c.run}
                {c.cells !== null ? ` · ${c.cells} cells` : ''}
              </option>
            )}
          </For>
          <Show when={from()?.file}>{(f) => <option value={`file:${f()}`}>{f()}</option>}</Show>
          <option value="file">An export file…</option>
        </select>
        <input
          ref={fileInput}
          type="file"
          accept=".npz"
          hidden
          data-testid="seed-file"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            if (f) params().set(SEED, { run: null, stream: null, file: props.source.addFile(f) });
            e.currentTarget.value = '';
          }}
        />
      </label>
      <Show when={props.source.unlistedNote?.()}>
        {(note) => (
          <details class="cala-seed-tip">
            <summary>Use a downloaded run</summary>
            <p class="cala-seed__note cala-muted" data-testid="seed-unlisted">
              {note()}
            </p>
          </details>
        )}
      </Show>
      <Show when={from()}>
        <div class="cala-seed__row" role="radiogroup" aria-label="Cells taken">
          <span class="cala-seed__label">Cells</span>
          <For
            each={
              [
                ['all', 'All'],
                ['qc_pass', 'Pass QC'],
                ['ids', 'Listed ids'],
              ] as const
            }
          >
            {([v, label]) => (
              <button
                type="button"
                role="radio"
                aria-checked={select() === v}
                class="cala-seed__seg"
                classList={{ 'cala-seed__seg--on': select() === v }}
                data-testid={`seed-select-${v}`}
                onClick={() => params().set(SELECT, v)}
              >
                {label}
              </button>
            )}
          </For>
        </div>
        <Show when={select() === 'ids'}>
          <label class="cala-seed__row">
            <span class="cala-seed__label">Ids</span>
            <input
              type="text"
              data-testid="seed-ids"
              placeholder="1, 4, 7-9"
              value={idsText()}
              onInput={(e) => setIdsText(e.currentTarget.value)}
              onChange={(e) => params().set(IDS, parseIds(e.currentTarget.value))}
            />
          </label>
        </Show>
        <div class="cala-seed__row" role="radiogroup" aria-label="What the run does with them">
          <span class="cala-seed__label">Then</span>
          <button
            type="button"
            role="radio"
            aria-checked={!apply()}
            class="cala-seed__seg"
            classList={{ 'cala-seed__seg--on': !apply() }}
            data-testid="seed-mode-seed"
            title="Discover refines these cells and finds new ones; new cells get ids above the seeds."
            onClick={() => params().set(APPLY, false)}
          >
            Refine + find new
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={apply()}
            class="cala-seed__seg"
            classList={{ 'cala-seed__seg--on': apply() }}
            data-testid="seed-mode-apply"
            title="Apply: trace these cells unchanged, with the source's ids (no Discover edits)."
            onClick={() => params().set(APPLY, true)}
          >
            Apply unchanged
          </button>
        </div>
        <Show when={failed()}>
          <p class="cala-seed__error" role="alert" data-testid="seed-error">
            {failed()}
          </p>
        </Show>
        <Show when={info()}>
          {(i) => (
            <div class="cala-seed__summary" data-testid="seed-summary">
              <div
                class="cala-seed__bar"
                role="meter"
                aria-label="Cells offered"
                aria-valuemin={0}
                aria-valuemax={i().cells}
                aria-valuenow={taken() ?? 0}
              >
                <div
                  class="cala-seed__fill"
                  style={{ width: `${i().cells > 0 ? (100 * (taken() ?? 0)) / i().cells : 0}%` }}
                />
              </div>
              <span class="cala-seed__count" data-testid="seed-offered">
                {taken() ?? '–'} of {i().cells} cells offered
              </span>
              <span
                class="cala-seed__chip"
                classList={{ 'cala-seed__chip--off': !i().reference }}
                title={
                  i().reference
                    ? "Aligned when the run starts: its first frames against the source's mean image."
                    : 'The source has no mean image: the cells are placed without alignment.'
                }
              >
                {i().reference ? 'aligns at start' : 'no alignment'}
              </span>
              <span
                class="cala-seed__chip"
                classList={{ 'cala-seed__chip--off': !i().skirts }}
                title={
                  i().skirts
                    ? 'The export carries skirts: its cells are rebuilt exactly.'
                    : 'An export before format 9: cells are rebuilt without their skirts.'
                }
              >
                {i().skirts ? 'exact rebuild' : 'no skirts'}
              </span>
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}

/** The run page's line about the run's seed: where the cells came from, how many were kept, how they were aligned. */
export function SeedRunLine(props: {
  pipeline: PipelineStore;
  report: () => SeedReport | null;
}): JSX.Element {
  const run = () => props.pipeline.seedRun();
  return (
    <Show when={run()}>
      {(s) => (
        <div class="cala-seed__summary cala-seed__run" data-testid="seed-run">
          <span class="cala-seed__chip">{s().request.apply ? 'Apply' : 'Seeded'}</span>
          <span>{s().origin.stream ?? s().origin.artifact}</span>
          <Show
            when={props.report()}
            fallback={<span class="cala-seed__count">placed with the first frames…</span>}
          >
            {(r) => (
              <>
                <div
                  class="cala-seed__bar"
                  role="meter"
                  aria-label="Cells kept"
                  aria-valuemin={0}
                  aria-valuemax={r().offered}
                  aria-valuenow={r().kept}
                >
                  <div
                    class="cala-seed__fill"
                    style={{ width: `${r().offered > 0 ? (100 * r().kept) / r().offered : 0}%` }}
                  />
                </div>
                <span class="cala-seed__count" data-testid="seed-kept">
                  {r().kept} of {r().offered} kept
                </span>
                <span
                  class="cala-seed__chip"
                  classList={{
                    'cala-seed__chip--off': r().method === 'failed' || r().method === 'none',
                  }}
                  data-testid="seed-alignment"
                  title={
                    r().ncc !== null
                      ? `Correlation ${r().ncc!.toFixed(2)} (chance ${r().chanceNcc?.toFixed(2) ?? '–'})`
                      : 'No alignment'
                  }
                >
                  {r().method === 'none'
                    ? 'not aligned'
                    : r().method === 'failed'
                      ? 'alignment failed'
                      : shiftLabel(r().transform)}
                </span>
              </>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}
