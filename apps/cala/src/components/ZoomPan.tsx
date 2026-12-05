/**
 * Zoom and pan of an image stage, shared by the field-of-view panel and the factors inspector:
 * the wheel zooms at the cursor, a drag pans, a press that does not move is a click, and the
 * controls give −, the zoom level, +, Fit and 1:1. The view (`fov-view.ts`) is applied as a CSS
 * transform (`viewTransform`) of a layer holding every canvas of the image, so overlays stay
 * aligned at any zoom; a click handler maps the pointer through the zoomed layer's own rect.
 */
import { createSignal, onCleanup, onMount, type Accessor, type JSX } from 'solid-js';
import { FIT_VIEW, MAX_ZOOM, oneToOneZoom, panBy, zoomAt, type FovView } from '../lib/fov-view.ts';

/** Wheel zoom per pixel of scroll: the factor is `exp(−deltaY · WHEEL_ZOOM)`. */
const WHEEL_ZOOM = 0.0015;
/** A press that moves less than this (px) is a click, not a drag. */
const CLICK_SLOP = 4;
/** Zoom factor of the − and + buttons. */
const ZOOM_STEP = 1.5;

/** The zoom state of one stage and the handlers that drive it (see `createZoomPan`). */
export interface ZoomPan {
  view: Accessor<FovView>;
  setView: (v: FovView | ((v: FovView) => FovView)) => void;
  /** The view is zoomed in past Fit. */
  zoomed: () => boolean;
  /** Zoom by `factor` keeping stage point `(px, py)` (0..1 of the stage) in place. */
  zoomBy: (factor: number, px?: number, py?: number) => void;
  /** One recording pixel per CSS pixel, about the centre. */
  oneToOne: () => void;
  /** A press on the stage is in progress (not reactive: read it in handlers). */
  pressing: () => boolean;
  /** Pointer handlers for the stage element. */
  handlers: {
    onPointerDown: (e: PointerEvent) => void;
    onPointerMove: (e: PointerEvent) => void;
    onPointerUp: (e: PointerEvent) => void;
    onPointerCancel: () => void;
  };
}

/**
 * Zoom and pan for the stage `stage()` showing an image `imageWidth()` recording pixels wide.
 * `onClick` gets a press released without a drag; `onMove` every pointer move (hover).
 * The wheel listener is attached on mount (not passive: the wheel zooms instead of scrolling).
 */
export function createZoomPan(opts: {
  stage: () => HTMLElement;
  imageWidth: () => number;
  onClick: (e: PointerEvent) => void;
  onMove?: (e: PointerEvent) => void;
}): ZoomPan {
  const [view, setView] = createSignal<FovView>(FIT_VIEW);
  const stagePoint = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = opts.stage().getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const zoomBy = (factor: number, px = 0.5, py = 0.5) => setView((v) => zoomAt(v, factor, px, py));
  onMount(() => {
    const stage = opts.stage();
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const [px, py] = stagePoint(e);
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomBy(Math.exp(-dy * WHEEL_ZOOM), px, py);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    onCleanup(() => stage.removeEventListener('wheel', onWheel));
  });

  let press: { x: number; y: number; id: number; moved: boolean } | null = null;
  const handlers = {
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      press = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
    },
    onPointerMove: (e: PointerEvent) => {
      opts.onMove?.(e);
      if (!press || press.id !== e.pointerId) return;
      const dx = e.clientX - press.x;
      const dy = e.clientY - press.y;
      if (!press.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
      const stage = opts.stage();
      if (!press.moved) {
        press.moved = true;
        stage.setPointerCapture?.(e.pointerId);
      }
      const r = stage.getBoundingClientRect();
      setView((v) => panBy(v, dx / r.width, dy / r.height));
      press.x = e.clientX;
      press.y = e.clientY;
    },
    onPointerUp: (e: PointerEvent) => {
      const p = press;
      press = null;
      if (!p || p.id !== e.pointerId) return;
      opts.stage().releasePointerCapture?.(e.pointerId);
      if (!p.moved) opts.onClick(e);
    },
    onPointerCancel: () => {
      press = null;
    },
  };
  return {
    view,
    setView,
    zoomed: () => view().zoom > 1.0001,
    zoomBy,
    oneToOne: () => {
      const z = oneToOneZoom(opts.imageWidth(), opts.stage().getBoundingClientRect().width);
      setView((v) => zoomAt({ ...v, zoom: 1 }, z, 0.5, 0.5));
    },
    pressing: () => press !== null,
    handlers,
  };
}

/** The zoom buttons over a stage: −, the zoom level, +, Fit and 1:1 (class `cala-fov__zoom`). */
export function ZoomControls(props: { zoom: ZoomPan; levelTestid?: string }): JSX.Element {
  const z = () => props.zoom;
  return (
    <div
      class="cala-fov__zoom"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Zoom out"
        disabled={!z().zoomed()}
        onClick={() => z().zoomBy(1 / ZOOM_STEP)}
      >
        &minus;
      </button>
      <span class="cala-fov__zoom-level" data-testid={props.levelTestid}>
        {Math.round(z().view().zoom * 100)}%
      </span>
      <button
        type="button"
        aria-label="Zoom in"
        disabled={z().view().zoom >= MAX_ZOOM}
        onClick={() => z().zoomBy(ZOOM_STEP)}
      >
        +
      </button>
      <button
        type="button"
        title="Fit the whole field of view"
        onClick={() => z().setView(FIT_VIEW)}
      >
        Fit
      </button>
      <button
        type="button"
        title="One recording pixel per screen pixel"
        onClick={() => z().oneToOne()}
      >
        1:1
      </button>
    </div>
  );
}
