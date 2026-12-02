import type { Component } from 'solid-js';
import { For, Show, createMemo, createSignal } from 'solid-js';
import { DataTable } from '@calab/ui';
import { downloadText, parseCsv, toCsv } from '@calab/io';

/** One table of a run: its file name and CSV text. */
export interface ResultTable {
  name: string;
  csv: string;
}

const isNumeric = (rows: string[][], c: number): boolean =>
  rows.length > 0 && rows.every((r) => r[c] === '' || Number.isFinite(Number(r[c])));

/**
 * The Tables view of the Results window: the run's tables on the left, the chosen one on the
 * right with filter, sort, paging, Copy (the filtered rows, with the notes) and download. The notes
 * say what the values depend on and lead every copied or downloaded table as `#` lines.
 */
export const TablesView: Component<{ tables: ResultTable[]; notes: string[] }> = (p) => {
  const [at, setAt] = createSignal(0);
  const [copied, setCopied] = createSignal<string | null>(null);
  const table = createMemo(() => {
    const t = p.tables[Math.min(at(), p.tables.length - 1)];
    const { header, rows } = parseCsv(t.csv);
    return { ...t, header, rows };
  });
  const columns = () =>
    table().header.map((label, c) => ({ label, numeric: isNumeric(table().rows, c) }));
  const copy = async (rows: readonly (readonly string[])[]) => {
    const text = toCsv(table().header, rows, p.notes);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(`Copied ${rows.length} rows.`);
    } catch {
      setCopied('The browser did not allow copying: use Download instead.');
    }
  };
  return (
    <div class="rw-tables" data-testid="rw-tables">
      <ul class="rw-tables__list">
        <For each={p.tables}>
          {(t, i) => (
            <li>
              <button
                type="button"
                class="configure-nav__item"
                classList={{ 'configure-nav__item--active': at() === i() }}
                data-testid="rw-table-file"
                onClick={() => {
                  setAt(i());
                  setCopied(null);
                }}
              >
                <span class="configure-nav__title">{t.name}</span>
                <span class="configure-nav__summary">{parseCsv(t.csv).rows.length} rows</span>
              </button>
            </li>
          )}
        </For>
      </ul>
      <div class="rw-tables__body">
        <details class="rw-tables__notes">
          <summary>What the values depend on ({p.notes.length} notes saved with the table)</summary>
          <ul>
            <For each={p.notes}>{(n) => <li>{n}</li>}</For>
          </ul>
        </details>
        <Show when={table()} keyed>
          {(t) => (
            <DataTable
              label={t.name}
              testid="rw-table"
              columns={columns()}
              rows={t.rows}
              onCopy={(rows) => void copy(rows)}
              actions={
                <button
                  type="button"
                  class="btn-secondary btn-small"
                  data-testid="rw-table-download"
                  onClick={() => downloadText(t.name, toCsv(t.header, t.rows, p.notes), 'text/csv')}
                >
                  Download
                </button>
              }
            />
          )}
        </Show>
        <Show when={copied()}>
          {(m) => (
            <p class="cabana-hint" data-testid="rw-table-copied">
              {m()}
            </p>
          )}
        </Show>
      </div>
    </div>
  );
};
