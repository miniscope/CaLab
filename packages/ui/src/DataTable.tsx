import { For, Show, createMemo, createSignal, type JSX } from 'solid-js';

/** One column of a {@link DataTable}. */
export interface DataColumn {
  /** The header text; also what Copy writes as the column's name. */
  label: string;
  /** Sort as numbers (empty and non-numeric cells last) instead of as text. */
  numeric?: boolean;
}

export interface DataTableProps {
  columns: readonly DataColumn[];
  /** The rows, one text per column. */
  rows: readonly (readonly string[])[];
  /** Rows per page (default 50). */
  pageSize?: number;
  /** Called with the rows as filtered and sorted when Copy is pressed (absent: no Copy button). */
  onCopy?: (rows: readonly (readonly string[])[]) => void;
  /** Controls after the filter (a download button). */
  actions?: JSX.Element;
  /** Accessible name of the table. */
  label: string;
  testid?: string;
}

/** The rows of `rows` that contain `filter` (case-insensitive) in any cell. */
export function filterRows(
  rows: readonly (readonly string[])[],
  filter: string,
): (readonly string[])[] {
  const f = filter.trim().toLowerCase();
  return f === '' ? [...rows] : rows.filter((r) => r.some((c) => c.toLowerCase().includes(f)));
}

/**
 * `rows` sorted by column `col`, ascending or descending; the sort is stable. Numeric columns
 * sort by value with empty and non-numeric cells last in both directions.
 */
export function sortRows(
  rows: readonly (readonly string[])[],
  col: number,
  dir: 'asc' | 'desc',
  numeric: boolean,
): (readonly string[])[] {
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((r, i) => [r, i] as const)
    .sort(([a, ia], [b, ib]) => {
      let d = 0;
      if (numeric) {
        const x = a[col] === '' ? NaN : Number(a[col]);
        const y = b[col] === '' ? NaN : Number(b[col]);
        const nx = Number.isNaN(x);
        const ny = Number.isNaN(y);
        if (nx !== ny) return nx ? 1 : -1;
        if (!nx) d = sign * (x - y);
      } else d = sign * a[col].localeCompare(b[col]);
      return d !== 0 ? d : ia - ib;
    })
    .map(([r]) => r);
}

/**
 * A results table: a filter over every cell, sorting by a click on a header (again: the other
 * way), paging, and an optional Copy of the filtered rows. Text only; the caller formats values.
 */
export function DataTable(p: DataTableProps): JSX.Element {
  const [filter, setFilter] = createSignal('');
  const [sort, setSort] = createSignal<{ col: number; dir: 'asc' | 'desc' } | null>(null);
  const [page, setPage] = createSignal(0);
  const size = () => p.pageSize ?? 50;
  const shown = createMemo(() => {
    const f = filterRows(p.rows, filter());
    const s = sort();
    return s ? sortRows(f, s.col, s.dir, !!p.columns[s.col]?.numeric) : f;
  });
  const pages = () => Math.max(1, Math.ceil(shown().length / size()));
  const at = () => Math.min(page(), pages() - 1);
  const slice = () => shown().slice(at() * size(), (at() + 1) * size());
  const onHead = (col: number) => {
    const s = sort();
    setSort(s?.col === col ? { col, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { col, dir: 'asc' });
    setPage(0);
  };
  return (
    <div class="data-table" data-testid={p.testid}>
      <div class="data-table__bar">
        <input
          type="search"
          class="data-table__filter"
          placeholder="Filter rows"
          aria-label={`Filter ${p.label}`}
          value={filter()}
          data-testid={p.testid ? `${p.testid}-filter` : undefined}
          onInput={(e) => {
            setFilter(e.currentTarget.value);
            setPage(0);
          }}
        />
        <span class="data-table__count" data-testid={p.testid ? `${p.testid}-count` : undefined}>
          {shown().length === p.rows.length
            ? `${p.rows.length} rows`
            : `${shown().length} of ${p.rows.length} rows`}
        </span>
        <Show when={p.onCopy}>
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid={p.testid ? `${p.testid}-copy` : undefined}
            onClick={() => p.onCopy?.(shown())}
          >
            Copy table
          </button>
        </Show>
        {p.actions}
      </div>
      <div class="data-table__scroll">
        <table aria-label={p.label}>
          <thead>
            <tr>
              <For each={p.columns}>
                {(c, i) => (
                  <th
                    aria-sort={
                      sort()?.col === i()
                        ? sort()!.dir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                  >
                    <button type="button" class="data-table__sort" onClick={() => onHead(i())}>
                      {c.label}
                      {sort()?.col === i() ? (sort()!.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                )}
              </For>
            </tr>
          </thead>
          <tbody>
            <For each={slice()}>
              {(r) => (
                <tr>
                  <For each={r as string[]}>
                    {(v, i) => (
                      <td classList={{ 'data-table__num': !!p.columns[i()]?.numeric }}>{v}</td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
      <Show when={pages() > 1}>
        <div class="data-table__pages">
          <button
            type="button"
            class="btn-secondary btn-small"
            disabled={at() === 0}
            onClick={() => setPage(at() - 1)}
          >
            Previous
          </button>
          <span data-testid={p.testid ? `${p.testid}-page` : undefined}>
            Page {at() + 1} of {pages()}
          </span>
          <button
            type="button"
            class="btn-secondary btn-small"
            disabled={at() >= pages() - 1}
            onClick={() => setPage(at() + 1)}
          >
            Next
          </button>
        </div>
      </Show>
    </div>
  );
}
