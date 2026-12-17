import type { Component, JSX } from 'solid-js';
import { Show, createSignal } from 'solid-js';
import { Dialog, Menu, StatusNote } from '@calab/ui';
import { canvasPng, svgMarkup, svgPng } from '@calab/ui/chart';
import { errMsg } from '@calab/core';
import { downloadBlob, downloadText } from '@calab/io';
import { Help } from './Help.tsx';

/** The figure element inside `host`: the first element matching `select`, else its first SVG or canvas. */
function figureIn(host: HTMLElement, select?: string): SVGSVGElement | HTMLCanvasElement | null {
  const el = select ? host.querySelector(select) : null;
  const fig = el && (el instanceof SVGSVGElement || el instanceof HTMLCanvasElement) ? el : null;
  return (
    fig ??
    (el?.querySelector('svg, canvas') as SVGSVGElement | HTMLCanvasElement | null) ??
    (host.querySelector('svg, canvas') as SVGSVGElement | HTMLCanvasElement | null)
  );
}

/**
 * A figure with its tools: Expand (the same figure in a large window) and export as SVG (SVG
 * figures only), PNG (2× the drawn size, canvas figures without smoothing) and the CSV of the values it draws. `children` is called once per place it is shown.
 */
export const FigureFrame: Component<{
  title: string;
  /** File names start with this (no extension). */
  name: string;
  /** CSS selector of the figure element inside the children (absent: the first SVG or canvas). */
  select?: string;
  /** The CSV text of the values drawn (absent: no CSV button). */
  csv?: () => string;
  /** Help text beside the title (absent: no help marker). */
  help?: string;
  testid: string;
  children: () => JSX.Element;
}> = (p) => {
  const [expanded, setExpanded] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let host!: HTMLDivElement;
  const fig = () => figureIn(host, p.select);
  const background = () => getComputedStyle(document.body).backgroundColor;
  const png = async () => {
    setError(null);
    try {
      const f = fig();
      if (!f) throw new Error('The figure is not drawn.');
      const blob =
        f instanceof SVGSVGElement ? await svgPng(f, 2, background()) : await canvasPng(f, 2);
      downloadBlob(`${p.name}.png`, blob);
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const svg = () => {
    setError(null);
    const f = fig();
    if (f instanceof SVGSVGElement) downloadText(`${p.name}.svg`, svgMarkup(f), 'image/svg+xml');
    else setError('This figure is drawn on a canvas: export it as PNG.');
  };
  return (
    <figure class="figure-frame" data-testid={p.testid}>
      <figcaption class="figure-frame__bar">
        <span class="figure-frame__title">
          {p.title}
          <Show when={p.help}>{(h) => <Help label={`About ${p.title}`}>{h()}</Help>}</Show>
        </span>
        <span class="figure-frame__tools">
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid={`${p.testid}-expand`}
            onClick={() => setExpanded(true)}
          >
            Expand
          </button>
          <Menu
            label="Export"
            alignEnd
            testid={`${p.testid}-export`}
            items={[
              { label: 'SVG', testid: `${p.testid}-svg`, onSelect: svg },
              { label: 'PNG', testid: `${p.testid}-png`, onSelect: () => void png() },
              ...(p.csv
                ? [
                    {
                      label: 'CSV',
                      testid: `${p.testid}-csv`,
                      onSelect: () => downloadText(`${p.name}.csv`, p.csv!()),
                    },
                  ]
                : []),
            ]}
          />
        </span>
      </figcaption>
      <div ref={host} class="figure-frame__body">
        {p.children()}
      </div>
      <Show when={error()}>{(m) => <StatusNote tone="critical">{m()}</StatusNote>}</Show>
      <Show when={expanded()}>
        <Dialog
          closeIcon
          title={p.title}
          size="wide"
          testid={`${p.testid}-expanded`}
          onClose={() => setExpanded(false)}
        >
          <div class="figure-frame__expanded">{p.children()}</div>
        </Dialog>
      </Show>
    </figure>
  );
};
