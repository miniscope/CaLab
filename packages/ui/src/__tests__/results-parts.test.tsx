import { describe, it, expect, afterEach } from 'vitest';
import { render } from 'solid-js/web';
import { DataTable, filterRows, sortRows } from '../DataTable.tsx';
import { svgMarkup, svgSize } from '../chart/figure-export.ts';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mount(fn: () => import('solid-js').JSX.Element): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(fn, host);
  return host;
}

const ROWS = [
  ['1', 'run', '0.5'],
  ['2', 'rest', ''],
  ['3', 'run', '0.01'],
  ['4', 'groom', '2'],
];

describe('DataTable rows', () => {
  it('filters on any cell, ignoring case', () => {
    expect(filterRows(ROWS, 'RUN').map((r) => r[0])).toEqual(['1', '3']);
    expect(filterRows(ROWS, '  ')).toHaveLength(4);
  });

  it('sorts numbers by value with empty cells last both ways, and text stably', () => {
    expect(sortRows(ROWS, 2, 'asc', true).map((r) => r[0])).toEqual(['3', '1', '4', '2']);
    expect(sortRows(ROWS, 2, 'desc', true).map((r) => r[0])).toEqual(['4', '1', '3', '2']);
    expect(sortRows(ROWS, 1, 'asc', false).map((r) => r[0])).toEqual(['4', '2', '1', '3']);
  });
});

describe('DataTable', () => {
  it('pages, filters, sorts on a header click and copies the shown rows', () => {
    let copied: readonly (readonly string[])[] = [];
    const host = mount(() => (
      <DataTable
        label="cells"
        testid="t"
        pageSize={2}
        columns={[
          { label: 'cell', numeric: true },
          { label: 'state' },
          { label: 'p', numeric: true },
        ]}
        rows={ROWS}
        onCopy={(r) => (copied = r)}
      />
    ));
    const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement;
    const bodyRows = () =>
      Array.from(host.querySelectorAll('tbody tr')).map((tr) => tr.firstElementChild?.textContent);
    expect(q('t-count').textContent).toBe('4 rows');
    expect(q('t-page').textContent).toBe('Page 1 of 2');
    expect(bodyRows()).toEqual(['1', '2']);
    const filter = q('t-filter') as HTMLInputElement;
    filter.value = 'run';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('t-count').textContent).toBe('2 of 4 rows');
    const pHead = host.querySelectorAll('thead button')[2] as HTMLButtonElement;
    pHead.click();
    expect(bodyRows()).toEqual(['3', '1']);
    pHead.click();
    expect(bodyRows()).toEqual(['1', '3']);
    q('t-copy').click();
    expect(copied.map((r) => r[0])).toEqual(['1', '3']);
  });
});

describe('figure export', () => {
  it('inlines computed styles and sets the size and namespace on a copy', () => {
    const host = mount(() => (
      <svg viewBox="0 0 120 60" data-testid="fig">
        <line x1="0" y1="0" x2="10" y2="10" style={{ stroke: 'rgb(255, 0, 0)' }} />
      </svg>
    ));
    const svg = host.querySelector('svg') as SVGSVGElement;
    expect(svgSize(svg)).toEqual({ width: 120, height: 60 });
    const text = svgMarkup(svg);
    expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(text).toContain('width="120"');
    expect(text).toContain('stroke:rgb(255, 0, 0)');
    expect(svg.getAttribute('width')).toBeNull();
  });
});

describe('orange / purple map', () => {
  it('runs purple, near-white, orange and clamps outside [-1, 1]', async () => {
    const { orangePurpleRGB } = await import('../chart/colormap.ts');
    expect(orangePurpleRGB(-1)).toEqual([94, 60, 153]);
    expect(orangePurpleRGB(-5)).toEqual([94, 60, 153]);
    expect(orangePurpleRGB(1)).toEqual([230, 97, 1]);
    const [r, g, b] = orangePurpleRGB(0);
    expect(Math.min(r, g, b)).toBeGreaterThan(240);
  });
});
