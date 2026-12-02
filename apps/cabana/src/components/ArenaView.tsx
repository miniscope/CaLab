import type { Component } from 'solid-js';
import { For, Show, createEffect, createMemo, createResource, createSignal } from 'solid-js';
import {
  SegmentedControl,
  StatusNote,
  ParamForm,
  createThemeVersion,
  resolveCssColor,
} from '@calab/ui';
import { listDataFiles } from '@calab/project';
import { OKABE_ITO } from '@calab/ui/palette';
import { CABANA_PARAMS_SCHEMA } from '../params/schema.ts';
import { opened, prepared, session } from '../lib/project-store.ts';
import { params, resetParam, setParam, setParams, sourceAt } from '../lib/settings-store.ts';
import {
  arenaToPx,
  outlineCorners,
  scaleFromPoints,
  type ArenaFrame,
  type Point,
} from '../lib/arena-geometry.ts';
import { Note } from './Note.tsx';

const IMAGE = /\.(png|jpe?g|webp|bmp|gif)$/i;
const VIDEO = /\.(mp4|m4v|webm|mov|avi|mkv)$/i;
const ARENA_POINTERS = new Set(
  [
    'cm_per_px',
    'origin_x_px',
    'origin_y_px',
    'flip_y',
    'rotation_deg',
    'offset_x_cm',
    'offset_y_cm',
    'width_cm',
    'height_cm',
  ].map((k) => `/preprocess/arena/${k}`),
);

/** A backdrop: a decoded image, or the video it is a frame of. */
interface Backdrop {
  name: string;
  source: CanvasImageSource;
  w: number;
  h: number;
  video: HTMLVideoElement | null;
}

const valueAt = (pointer: string): unknown =>
  pointer
    .split('/')
    .slice(1)
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], params());

async function loadImage(file: File): Promise<Backdrop> {
  const bmp = await createImageBitmap(file);
  return { name: file.name, source: bmp, w: bmp.width, h: bmp.height, video: null };
}

function loadVideo(file: File): Promise<Backdrop> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = URL.createObjectURL(file);
    v.onloadeddata = () =>
      resolve({ name: file.name, source: v, w: v.videoWidth, h: v.videoHeight, video: v });
    v.onerror = () =>
      reject(
        new Error(
          `This browser cannot decode ${file.name} (AVI and some codecs are not supported). Use an image of the arena, or convert the video to MP4.`,
        ),
      );
  });
}

/**
 * Arena setup over a backdrop (an image, or a frame of a browser-decodable video): the scale from
 * two clicked points a known distance apart, the origin from one click, and the outline of the
 * arena. Values go to the settings layers (`preprocess.arena`), so they save with the config file
 * or as the project's defaults.
 */
export const ArenaView: Component = () => {
  let canvas!: HTMLCanvasElement;
  const theme = createThemeVersion();
  const [backdrop, setBackdrop] = createSignal<Backdrop | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [tool, setTool] = createSignal<'view' | 'scale' | 'origin'>('view');
  const [pts, setPts] = createSignal<Point[]>([]);
  const [dist, setDist] = createSignal('');
  const [videoT, setVideoT] = createSignal(0);
  const [tick, setTick] = createSignal(0);

  const [candidates] = createResource(
    () => {
      const p = opened();
      const s = session();
      return p && s ? { p, s: s.session } : null;
    },
    async (k) =>
      (await listDataFiles(k.p.folder, k.s, (n) => IMAGE.test(n) || VIDEO.test(n))).map((c) => ({
        path: c.path,
        file: c.file,
      })),
  );

  const open = async (file: File) => {
    setError(null);
    setPts([]);
    try {
      setBackdrop(
        IMAGE.test(file.name) || file.type.startsWith('image/')
          ? await loadImage(file)
          : await loadVideo(file),
      );
    } catch (e) {
      setBackdrop(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const arena = createMemo<ArenaFrame | null>(() => {
    const a = params().preprocess.arena;
    return a.cm_per_px ? ({ ...a, cm_per_px: a.cm_per_px } as ArenaFrame) : null;
  });

  const draw = () => {
    theme();
    tick();
    const b = backdrop();
    if (!canvas || !b) return;
    canvas.width = b.w;
    canvas.height = b.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(b.source, 0, 0);
    const k = Math.max(1, b.w / 640);
    ctx.lineWidth = 2 * k;
    const a = arena();
    const a0 = params().preprocess.arena;
    if (a) {
      const wcm = a0.width_cm;
      const hcm = a0.height_cm;
      if (wcm && hcm) {
        const c = outlineCorners(a, wcm, hcm);
        ctx.strokeStyle = OKABE_ITO.yellow;
        ctx.beginPath();
        c.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.closePath();
        ctx.stroke();
      }
      const pre = prepared()?.pre;
      if (pre) {
        ctx.strokeStyle = OKABE_ITO.skyBlue;
        ctx.lineWidth = 1 * k;
        ctx.beginPath();
        let pen = false;
        const n = pre.xCm.length;
        const step = Math.max(1, Math.floor(n / 4000));
        for (let i = 0; i < n; i += step) {
          if (!Number.isFinite(pre.xCm[i]) || !Number.isFinite(pre.yCm[i])) {
            pen = false;
            continue;
          }
          const p = arenaToPx(a, { x: pre.xCm[i], y: pre.yCm[i] });
          if (pen) ctx.lineTo(p.x, p.y);
          else {
            ctx.moveTo(p.x, p.y);
            pen = true;
          }
        }
        ctx.stroke();
      }
    }
    // Origin cross.
    ctx.strokeStyle = OKABE_ITO.vermillion;
    ctx.lineWidth = 2 * k;
    const ox = a0.origin_x_px;
    const oy = a0.origin_y_px;
    if (ox || oy) {
      ctx.beginPath();
      ctx.moveTo(ox - 10 * k, oy);
      ctx.lineTo(ox + 10 * k, oy);
      ctx.moveTo(ox, oy - 10 * k);
      ctx.lineTo(ox, oy + 10 * k);
      ctx.stroke();
    }
    ctx.strokeStyle = OKABE_ITO.reddishPurple;
    ctx.fillStyle = OKABE_ITO.reddishPurple;
    const p = pts();
    p.forEach((q) => {
      ctx.beginPath();
      ctx.arc(q.x, q.y, 4 * k, 0, 2 * Math.PI);
      ctx.fill();
    });
    if (p.length === 2) {
      ctx.beginPath();
      ctx.moveTo(p[0].x, p[0].y);
      ctx.lineTo(p[1].x, p[1].y);
      ctx.stroke();
    }
    resolveCssColor(canvas, 'var(--ink-1)');
  };
  createEffect(draw);

  const onClick = (e: MouseEvent) => {
    const b = backdrop();
    if (!b || tool() === 'view') return;
    const r = canvas.getBoundingClientRect();
    const p = {
      x: ((e.clientX - r.left) / r.width) * b.w,
      y: ((e.clientY - r.top) / r.height) * b.h,
    };
    if (tool() === 'origin') {
      setParams({
        '/preprocess/arena/origin_x_px': Math.round(p.x * 10) / 10,
        '/preprocess/arena/origin_y_px': Math.round(p.y * 10) / 10,
        '/preprocess/arena/flip_y': true,
      });
      setTool('view');
    } else setPts((q) => (q.length >= 2 ? [p] : [...q, p]));
  };

  const scale = createMemo(() => {
    const p = pts();
    return p.length === 2 ? scaleFromPoints(p[0], p[1], Number(dist())) : null;
  });
  const applyScale = () => {
    const s = scale();
    if (s) setParam('/preprocess/arena/cm_per_px', s);
  };
  const seek = (t: number) => {
    const v = backdrop()?.video;
    if (!v) return;
    setVideoT(t);
    v.onseeked = () => setTick((n) => n + 1);
    v.currentTime = t;
  };

  return (
    <div class="arena" data-testid="arena-view">
      <div class="arena__sources">
        <label class="btn-secondary settings__file">
          Open image or video
          <input
            type="file"
            accept="image/*,video/*,.avi"
            data-testid="arena-file"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) void open(f);
            }}
          />
        </label>
        <For each={candidates() ?? []}>
          {(c) => (
            <button type="button" class="btn-secondary" onClick={() => void open(c.file)}>
              {c.path.split('/').pop()}
            </button>
          )}
        </For>
      </div>
      <Show when={error()}>{(m) => <StatusNote tone="critical">{m()}</StatusNote>}</Show>
      <Show
        when={backdrop()}
        fallback={
          <Note>
            Open a picture of the arena, or a frame of a video the browser can decode, to set the
            scale and outline. The values below can also be typed.
          </Note>
        }
      >
        {(b) => (
          <>
            <div class="arena__tools">
              <SegmentedControl
                size="sm"
                aria-label="Tool"
                value={tool()}
                options={[
                  { value: 'view', label: 'View' },
                  { value: 'scale', label: 'Scale: two points' },
                  { value: 'origin', label: 'Origin: one point' },
                ]}
                onChange={setTool}
              />
              <Show when={tool() === 'scale'}>
                <label>
                  Distance between the points
                  <input
                    type="number"
                    min="0"
                    step="any"
                    data-testid="arena-distance"
                    value={dist()}
                    onInput={(e) => setDist(e.currentTarget.value)}
                  />{' '}
                  cm
                </label>
                <button
                  type="button"
                  class="btn-secondary"
                  data-testid="arena-apply-scale"
                  disabled={!scale()}
                  onClick={applyScale}
                >
                  Set scale{scale() ? ` (${scale()!.toPrecision(4)} cm/px)` : ''}
                </button>
              </Show>
              <Show when={b().video}>
                <label>
                  Frame at
                  <input
                    type="range"
                    min="0"
                    max={b().video?.duration ?? 0}
                    step="any"
                    value={videoT()}
                    onInput={(e) => seek(Number(e.currentTarget.value))}
                  />
                </label>
              </Show>
            </div>
            <canvas
              ref={canvas}
              class="arena__canvas"
              data-testid="arena-canvas"
              onClick={onClick}
            />
            <p class="arena__legend">
              Outline in yellow, origin in red, tracked path in blue. Edits here change the settings
              of the whole project (Manage project › Project settings saves them).
            </p>
          </>
        )}
      </Show>
      <ParamForm
        schema={CABANA_PARAMS_SCHEMA}
        level="main"
        flat
        value={valueAt}
        source={sourceAt}
        onChange={setParam}
        onReset={resetParam}
        include={(f) => ARENA_POINTERS.has(f.pointer)}
        testid="arena-form"
      />
      <Show when={session()?.behavior.status !== 'ok'}>
        <Note>No behaviour yet: the path is drawn once it is imported.</Note>
      </Show>
    </div>
  );
};
