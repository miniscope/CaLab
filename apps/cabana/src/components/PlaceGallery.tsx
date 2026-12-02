import type { Component } from 'solid-js';
import { For, Show, createMemo, createSignal } from 'solid-js';
import { SegmentedControl } from '@calab/ui';
import { mapOf } from '../lib/place-results.ts';
import { selectedCell, setSelectedCell, type PlaceRunView } from '../lib/place-store.ts';
import {
  cellOrder,
  colorRange,
  populationPeak,
  type ColorScale,
  type SortKey,
} from '../lib/place-view-model.ts';
import { RateMap } from './RateMap.tsx';

const SORTS: { value: SortKey; label: string }[] = [
  { value: 'information', label: 'Information' },
  { value: 'stability', label: 'Stability' },
  { value: 'p', label: 'p-value' },
  { value: 'cell', label: 'Cell id' },
];

/** The rate map of every cell, sorted and filtered; click a map to inspect its cell. */
export const PlaceGallery: Component<{ run: PlaceRunView }> = (props) => {
  const [sort, setSort] = createSignal<SortKey>('information');
  const [placeOnly, setPlaceOnly] = createSignal(true);
  const [mode, setMode] = createSignal<'own' | 'fixed'>('own');
  const [fixedMax, setFixedMax] = createSignal<number | null>(null);
  const r = () => props.run.results;
  const fixed = () => fixedMax() ?? populationPeak(r());
  const scale = (): ColorScale =>
    mode() === 'own' ? { mode: 'own' } : { mode: 'fixed', max: fixed() };
  const order = createMemo(() => cellOrder(r(), sort(), placeOnly()));
  return (
    <div class="place-gallery" data-testid="place-gallery">
      <div class="place-gallery__controls">
        <SegmentedControl
          aria-label="Sort cells by"
          size="sm"
          value={sort()}
          onChange={setSort}
          options={SORTS}
        />
        <label>
          <input
            type="checkbox"
            checked={placeOnly()}
            onChange={(e) => setPlaceOnly(e.currentTarget.checked)}
            data-testid="gallery-place-only"
          />{' '}
          Place cells only
        </label>
        <SegmentedControl
          aria-label="Colour scale"
          size="sm"
          value={mode()}
          onChange={setMode}
          options={[
            { value: 'own', label: 'Each map to its own peak' },
            { value: 'fixed', label: 'One fixed range' },
          ]}
        />
        <Show when={mode() === 'fixed'}>
          <label>
            0 to{' '}
            <input
              type="number"
              min="0"
              step="any"
              value={fixed()}
              onChange={(e) => {
                const v = Number(e.currentTarget.value);
                if (v > 0) setFixedMax(v);
              }}
              data-testid="gallery-fixed-max"
            />{' '}
            activity per second
          </label>
        </Show>
      </div>
      <p class="place-gallery__note" data-testid="gallery-scale-note">
        {mode() === 'own'
          ? 'Every map is scaled from 0 to its own peak rate (printed under it): colours compare shapes, not rates.'
          : `Every map uses the same range, 0 to ${fixed().toPrecision(3)} activity per second (initially the highest peak among the place cells).`}
      </p>
      <Show when={order().length > 0} fallback={<p>No cell to show.</p>}>
        <div class="place-gallery__grid">
          <For each={order()}>
            {(c) => {
              const map = () => mapOf(r(), r().rateMaps, c);
              const hi = () => colorRange(map(), scale())[1];
              return (
                <figure
                  class="place-gallery__cell"
                  classList={{ 'is-selected': selectedCell() === c, 'is-place': !!r().isPlace[c] }}
                  data-testid="gallery-cell"
                >
                  <RateMap
                    map={map()}
                    nx={r().gridNx}
                    ny={r().gridNy}
                    hi={hi()}
                    width={96}
                    label={`Rate map of cell ${props.run.cellIds[c]}`}
                    onClick={() => setSelectedCell(c)}
                  />
                  <figcaption>
                    #{props.run.cellIds[c]}
                    <span>{mode() === 'own' ? ` peak ${hi().toPrecision(2)}` : ''}</span>
                  </figcaption>
                </figure>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
};
