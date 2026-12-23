import type { Component } from 'solid-js';
import { createSignal, onCleanup, Show } from 'solid-js';
import { SegmentedControl } from '@calab/ui';
import { sessionActivity } from '../lib/project-store.ts';
import { WINDOW_LENGTHS_S } from '../lib/timeline-model.ts';
import { lenS, sessionWindow, setLenS, setStart } from '../lib/viz-window.ts';

/**
 * "Window ▾": the length and start of the time window all plots share. The panel stays open
 * while the controls are used; Escape or a click outside closes it.
 */
export const WindowMenu: Component = () => {
  const [open, setOpen] = createSignal(false);
  let root!: HTMLDivElement;
  const a = sessionActivity;
  const span = () => {
    const s = a();
    return s ? { lo: s.frameTimes[0], hi: s.frameTimes[s.frames - 1] } : { lo: 0, hi: 1 };
  };
  const win = () => sessionWindow(span().lo, span().hi);
  const onDoc = (e: MouseEvent) => {
    if (open() && !root.contains(e.target as Node)) setOpen(false);
  };
  document.addEventListener('mousedown', onDoc);
  onCleanup(() => document.removeEventListener('mousedown', onDoc));
  const step = (dir: -1 | 1) => setStart(win().t0 + (dir * (win().t1 - win().t0)) / 2);
  return (
    <div
      ref={root}
      class="menu menu--end"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open()) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        class="btn-secondary btn-small menu__button"
        aria-haspopup="dialog"
        aria-expanded={open()}
        data-testid="window-menu"
        onClick={() => setOpen(!open())}
      >
        Window ▾
      </button>
      <Show when={open()}>
        <div
          class="menu__list viz-window"
          role="dialog"
          aria-label="Window"
          data-testid="window-panel"
        >
          <span class="viz-window__label">Length</span>
          <SegmentedControl
            size="sm"
            aria-label="Window length"
            value={String(lenS())}
            options={[
              ...WINDOW_LENGTHS_S.map((s) => ({ value: String(s), label: `${s} s` })),
              { value: 'all', label: 'All' },
            ]}
            onChange={(v) => setLenS(v === 'all' ? 'all' : Number(v))}
          />
          <span class="viz-window__label">Start</span>
          <div class="viz-window__start">
            <button
              type="button"
              class="btn-secondary btn-small"
              aria-label="Earlier"
              onClick={() => step(-1)}
            >
              ◀
            </button>
            <input
              type="range"
              aria-label="Window start"
              data-testid="timeline-start"
              min={span().lo}
              max={Math.max(span().lo, span().hi - (win().t1 - win().t0))}
              step="any"
              value={win().t0}
              onInput={(e) => setStart(Number(e.currentTarget.value))}
            />
            <button
              type="button"
              class="btn-secondary btn-small"
              aria-label="Later"
              onClick={() => step(1)}
            >
              ▶
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
};
