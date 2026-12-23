import type { Component } from 'solid-js';
import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { fieldsOf, mapOf } from '../lib/place-results.ts';
import { load, prepared } from '../lib/project-store.ts';
import { selectedCell, type PlaceRunView } from '../lib/place-store.ts';
import { activeFrames } from '../lib/place-view-model.ts';
import { Help } from './Help.tsx';
import { RateMap } from './RateMap.tsx';
import { rateMapTop } from './PlaceGallery.tsx';

const SIZE = 320;

const fmtP = (p: number): string =>
  Number.isFinite(p) ? (p < 0.001 ? '< 0.001' : p.toFixed(3)) : 'not tested';
const fmt = (v: number, d = 3): string => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');

/** One cell: its map, the two stability halves on the same range, its path with its activity, and the numbers. */
export const PlaceInspector: Component<{ run: PlaceRunView }> = (props) => {
  const c = () => selectedCell();
  const r = () => props.run.results;
  const [fraction, setFraction] = createSignal(0.2);
  const full = createMemo(() => (c() === null ? null : mapOf(r(), r().rateMaps, c() as number)));
  const a = createMemo(() => (c() === null ? null : mapOf(r(), r().rateMapsA, c() as number)));
  const b = createMemo(() => (c() === null ? null : mapOf(r(), r().rateMapsB, c() as number)));
  // The three maps share one range so the halves compare with each other and with the whole.
  const hi = createMemo(() => {
    const top = rateMapTop(props.run.results);
    return top > 0 ? top : 1;
  });
  let path: HTMLCanvasElement | undefined;
  createEffect(() => {
    const cell = c();
    const pre = prepared()?.pre;
    const act = load();
    if (!path || cell === null || !pre || act.state !== 'ready' || !act.activity) return;
    const ctx = path.getContext('2d');
    if (!ctx) return;
    const [x0, x1, y0, y1] = pre.info.extent_cm;
    const w = x1 - x0;
    const h = y1 - y0;
    path.width = SIZE;
    path.height = Math.round((SIZE * h) / w);
    const px = (x: number) => ((x - x0) / w) * path!.width;
    const py = (y: number) => path!.height - ((y - y0) / h) * path!.height;
    ctx.clearRect(0, 0, path.width, path.height);
    ctx.strokeStyle = 'rgba(128,128,128,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    let pen = false;
    for (let t = 0; t < pre.xCm.length; t++) {
      if (!Number.isFinite(pre.xCm[t])) {
        pen = false;
        continue;
      }
      if (pen) ctx.lineTo(px(pre.xCm[t]), py(pre.yCm[t]));
      else ctx.moveTo(px(pre.xCm[t]), py(pre.yCm[t]));
      pen = true;
    }
    ctx.stroke();
    const n = act.activity.frames;
    const row = act.activity.values.subarray(cell * n, (cell + 1) * n);
    ctx.fillStyle = 'rgba(220,60,60,0.85)';
    for (const { frame, level } of activeFrames(row, fraction())) {
      if (!Number.isFinite(pre.xCm[frame])) continue;
      ctx.beginPath();
      ctx.arc(px(pre.xCm[frame]), py(pre.yCm[frame]), 1.5 + 3 * level, 0, 2 * Math.PI);
      ctx.fill();
    }
  });
  return (
    <Show
      when={c() !== null}
      fallback={
        <p data-testid="inspector-empty">Click a cell in the gallery or the plot to inspect it.</p>
      }
    >
      {(() => {
        const cell = () => c() as number;
        return (
          <div class="place-inspector" data-testid="place-inspector">
            <h3>
              Cell {props.run.cellIds[cell()]}{' '}
              {r().isPlace[cell()] ? '(place cell)' : '(not a place cell)'}
            </h3>
            <div class="place-inspector__maps">
              <figure>
                <RateMap
                  map={full()!}
                  nx={r().gridNx}
                  ny={r().gridNy}
                  hi={hi()}
                  width={SIZE}
                  label="Rate map, whole session"
                  testid="inspector-map"
                />
                <figcaption>
                  Whole session
                  <Help label="About the whole-session map">
                    Neural signal per second in each arena bin over the whole session. This is the
                    map the place fields are found on.
                  </Help>
                </figcaption>
              </figure>
              <figure>
                <RateMap
                  map={a()!}
                  nx={r().gridNx}
                  ny={r().gridNy}
                  hi={hi()}
                  width={SIZE / 2}
                  label="Rate map, first stability half"
                />
                <figcaption>
                  Half A
                  <Help label="About the first half map">
                    The same map from the first half of the session. Together with Half B it gives
                    the stability: the correlation between the two halves.
                  </Help>
                </figcaption>
              </figure>
              <figure>
                <RateMap
                  map={b()!}
                  nx={r().gridNx}
                  ny={r().gridNy}
                  hi={hi()}
                  width={SIZE / 2}
                  label="Rate map, second stability half"
                />
                <figcaption>
                  Half B
                  <Help label="About the second half map">
                    The same map from the second half of the session. A cell with a stable place
                    field shows a similar pattern in Half A and Half B.
                  </Help>
                </figcaption>
              </figure>
              <figure>
                <canvas
                  ref={path}
                  class="place-inspector__path"
                  role="img"
                  aria-label="Path with the cell's active frames"
                  style={{ width: `${SIZE}px` }}
                />
                <figcaption>
                  Path; dots mark frames with a neural signal of at least{' '}
                  <input
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    value={fraction()}
                    onChange={(e) =>
                      setFraction(Math.min(1, Math.max(0, Number(e.currentTarget.value))))
                    }
                    aria-label="Fraction of the cell's 99th percentile"
                  />{' '}
                  of the cell's 99th percentile
                </figcaption>
              </figure>
            </div>
            <p class="place-inspector__scale">
              The three maps share one color range, 0 to {hi().toPrecision(3)} neural signal per
              second.
            </p>
            <table class="place-inspector__table">
              <thead>
                <tr>
                  <th />
                  <th>Value</th>
                  <th>p</th>
                  <th>p corrected</th>
                  <th title="The value minus the mean of its shift null. Compare groups on this, not on the value: information rises with the number of events alone.">
                    Minus null mean
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>Spatial information (bits per unit of neural signal)</th>
                  <td>{fmt(r().information[cell()])}</td>
                  <td>{fmtP(r().informationP[cell()])}</td>
                  <td>{fmtP(r().informationPAdj[cell()])}</td>
                  <td>{fmt(r().informationBiasCorrected[cell()])}</td>
                </tr>
                <tr>
                  <th>Stability (correlation of the halves)</th>
                  <td>{fmt(r().stability[cell()])}</td>
                  <td>{fmtP(r().stabilityP[cell()])}</td>
                  <td>{fmtP(r().stabilityPAdj[cell()])}</td>
                  <td>{fmt(r().stabilityBiasCorrected[cell()])}</td>
                </tr>
                <tr>
                  <th title="Mean rate inside the place fields over the mean rate outside them. Tested against the shift null.">
                    Field ratio (inside over outside the fields)
                  </th>
                  <td>{fmt(r().fieldRatio[cell()])}</td>
                  <td>{fmtP(r().fieldP[cell()])}</td>
                  <td>{fmtP(r().fieldPAdj[cell()])}</td>
                  <td>{fmt(r().fieldBiasCorrected[cell()])}</td>
                </tr>
              </tbody>
            </table>
            <p class="place-inspector__scale">
              Minus null mean: the value minus the mean of its shift null. Compare groups on it, not
              on the value: information rises with the number of events alone.
              <Show when={Number.isFinite(r().nEventsUsed[cell()])}>
                {' '}
                Events used: {r().nEventsUsed[cell()]} of the {r().nFramesUsed} frames that count
                (moving, in a bin).
              </Show>
            </p>
            <Show when={fieldsOf(r(), cell()).length > 0} fallback={<p>No place field.</p>}>
              <table class="place-inspector__fields">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Area (cm²)</th>
                    <th>Peak rate</th>
                    <th>Center (cm)</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={fieldsOf(r(), cell())}>
                    {(f, i) => (
                      <tr>
                        <td>{i() + 1}</td>
                        <td>{f.areaCm2.toFixed(1)}</td>
                        <td>{f.peakRate.toPrecision(3)}</td>
                        <td>
                          {f.centerXCm.toFixed(1)}, {f.centerYCm.toFixed(1)}
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
          </div>
        );
      })()}
    </Show>
  );
};
