import type { Component } from 'solid-js';
import { Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { errMsg, getAt } from '@calab/core';
import { Badge, Dialog, Menu, StatusNote, createThemeVersion, resolveCssColor } from '@calab/ui';
import { cabanaClient } from '../lib/cabana-client.ts';
import { load, opened, prepared, session, sessionActivity } from '../lib/project-store.ts';
import {
  params,
  projectParams,
  revertSetting,
  setParams,
  sourceAt,
} from '../lib/settings-store.ts';
import { prepareBehavior } from '../lib/prepare-behavior.ts';
import { CABANA_PARAMS_SCHEMA, schemaDefaults } from '../params/schema.ts';
import { resetDraft } from '../lib/restore-preview.ts';
import { worstWindow, withDraft } from '../lib/prep-preview.ts';
import { markReviewed } from '../lib/review-marks.ts';
import type { PreprocessedArrays } from '../workers/cabana-types.ts';
import { PreviewTick } from './qc/PreviewTick.tsx';
import { SettingsFields } from './SettingsFields.tsx';

/** The settings of this pop-up: gap filling, smoothing and speed. */
export const POSITION_PREP_POINTERS = ['/preprocess/tracking', '/preprocess/speed'] as const;
/** Length of the preview window, s. */
const PREVIEW_S = 10;
const H = 220;

/**
 * Position preprocessing with a live preview: the settings are a draft until Apply, which sets
 * them for the project (as any edit on the page) and marks the box reviewed. The preview shows
 * x position and speed on the ten seconds with the most untracked frames, as the settings in
 * force give them (gray) and as the draft gives them (purple).
 */
export const PositionPrepPopup: Component<{ onClose: () => void }> = (p) => {
  const [edits, setDraft] = createSignal<ReadonlyMap<string, unknown>>(new Map());
  /** Previewing the project's defaults in place of the draft; the draft is kept for unticking. */
  const [resetting, setResetting] = createSignal(false);
  const defaultsDraft = createMemo(() =>
    resetDraft(params(), projectParams(), POSITION_PREP_POINTERS, CABANA_PARAMS_SCHEMA),
  );
  const draft = () => (resetting() ? defaultsDraft() : edits());
  const [preview, setPreview] = createSignal<PreprocessedArrays | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const theme = createThemeVersion();
  let canvas!: HTMLCanvasElement;

  const value = (ptr: string) => (draft().has(ptr) ? draft().get(ptr) : getAt(params(), ptr));
  const edit = (ptr: string, v: unknown) => {
    // An edit while previewing the defaults goes back to the draft with this edit.
    setResetting(false);
    setDraft((d) => new Map(d).set(ptr, v));
  };
  const activity = sessionActivity;
  const behavior = () => {
    const l = load();
    return l.state === 'ready' ? l.behavior : null;
  };
  const window_ = createMemo<[number, number] | null>(() => {
    const pre = prepared()?.pre;
    const a = activity();
    return pre && a ? worstWindow(pre.tracked, a.frameTimes, PREVIEW_S) : null;
  });

  let token = 0;
  createEffect(
    on(draft, (d) => {
      const a = activity();
      const b = behavior();
      if (!a || !b) return;
      const mine = ++token;
      if (d.size === 0) {
        setPreview(null);
        return;
      }
      prepareBehavior(cabanaClient(), b, a.frameTimes, withDraft(params(), d))
        .then((r) => {
          if (mine !== token) return;
          setPreview(r.pre);
          setError(r.preError);
        })
        .catch((e: unknown) => {
          if (mine === token) setError(errMsg(e));
        });
    }),
  );
  onCleanup(() => {
    token++;
  });

  const draw = () => {
    theme();
    const w = window_();
    const now = prepared()?.pre;
    const a = activity();
    if (!canvas || !w || !now || !a) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || 600;
    canvas.width = cw * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cw, H);
    const [i0, i1] = w;
    const t0 = a.frameTimes[i0];
    const t1 = a.frameTimes[Math.max(i0, i1 - 1)];
    const lanes = [
      { key: 'xCm' as const, y0: 18, y1: H / 2 - 8, label: 'x, cm' },
      { key: 'speedCmS' as const, y0: H / 2 + 14, y1: H - 18, label: 'speed, cm/s' },
    ];
    const gray = resolveCssColor(canvas, 'var(--mark-neutral)');
    const purple = resolveCssColor(canvas, 'var(--review-prep)');
    const ink = resolveCssColor(canvas, 'var(--ink-3)');
    ctx.font = '11px system-ui, sans-serif';
    // Frames with no tracked position in the settings in force, shaded across both lanes.
    ctx.fillStyle = resolveCssColor(canvas, 'var(--chart-dim)');
    const fx = (i: number) => ((a.frameTimes[i] - t0) / Math.max(1e-9, t1 - t0)) * (cw - 8) + 4;
    for (let i = i0; i < i1; i++)
      if (!now.tracked[i]) ctx.fillRect(fx(i), 0, Math.max(1, fx(i + 1) - fx(i)), H - 14);
    for (const lane of lanes) {
      const series = [now[lane.key], preview()?.[lane.key]].filter(Boolean) as Float64Array[];
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of series)
        for (let i = i0; i < i1; i++)
          if (Number.isFinite(s[i])) {
            lo = Math.min(lo, s[i]);
            hi = Math.max(hi, s[i]);
          }
      if (!(hi > lo)) {
        lo = 0;
        hi = 1;
      }
      const x = (i: number) => ((a.frameTimes[i] - t0) / Math.max(1e-9, t1 - t0)) * (cw - 8) + 4;
      const y = (v: number) => lane.y1 - ((v - lo) / (hi - lo)) * (lane.y1 - lane.y0);
      ctx.fillStyle = ink;
      ctx.fillText(lane.label, 6, lane.y0 - 5);
      series.forEach((s, k) => {
        ctx.strokeStyle = k === 0 ? gray : purple;
        ctx.lineWidth = k === 0 ? 2 : 1.5;
        ctx.beginPath();
        let pen = false;
        for (let i = i0; i < i1; i++) {
          if (!Number.isFinite(s[i])) {
            pen = false;
            continue;
          }
          if (pen) ctx.lineTo(x(i), y(s[i]));
          else ctx.moveTo(x(i), y(s[i]));
          pen = true;
        }
        ctx.stroke();
      });
    }
    ctx.fillStyle = ink;
    ctx.fillText(`${(t0 - a.frameTimes[0]).toFixed(1)} s`, 4, H - 2);
  };
  const [size, setSize] = createSignal(0);
  const ro = new ResizeObserver(() => setSize(canvas?.clientWidth ?? 0));
  onCleanup(() => ro.disconnect());
  createEffect(() => {
    size();
    draw();
  });

  const apply = () => {
    // Reset puts the project's values back; the page's edits of them are dropped.
    if (resetting()) for (const ptr of draft().keys()) revertSetting(ptr);
    else setParams(Object.fromEntries(draft()));
    const pr = opened();
    const s = session();
    if (pr && s) markReviewed(pr.folder.rootName, s.session, 'behavior');
    p.onClose();
  };

  return (
    <Dialog
      closeIcon
      title="Position · Preprocess"
      tone="prep"
      size="wide"
      testid="prep-position"
      chips={
        <Badge tone="prep" testid="prep-draft-count">
          {draft().size === 0 ? 'no changes' : `${draft().size} changed, not applied`}
        </Badge>
      }
      note="Changes are a draft until Apply. Apply sets them for the whole project and marks this box reviewed."
      onClose={() => p.onClose()}
      aside={
        <>
          <SettingsFields
            prefixes={POSITION_PREP_POINTERS}
            value={value}
            source={(ptr) => (draft().has(ptr) ? 'ui' : sourceAt(ptr))}
            onChange={edit}
            onReset={(ptr) => edit(ptr, getAt(schemaDefaults(), ptr))}
            testid="prep-fields"
          />
          <PreviewTick
            label="Reset to defaults"
            previews="the project defaults"
            checked={resetting()}
            onChange={setResetting}
            disabled={
              defaultsDraft().size === 0 && !resetting() ? 'Already at the project defaults.' : null
            }
            testid="prep-reset"
          />
        </>
      }
      actions={
        <Menu
          label="Actions"
          alignEnd
          testid="prep-actions"
          items={[
            {
              label: draft().size === 0 ? 'Mark reviewed' : 'Apply changes',
              testid: 'prep-apply',
              onSelect: apply,
            },
            { label: 'Discard changes', testid: 'prep-discard', onSelect: () => p.onClose() },
          ]}
        />
      }
    >
      <Show
        when={prepared()?.pre}
        fallback={<StatusNote tone="warning">The session has no position to preview.</StatusNote>}
      >
        <p class="cabana-legend-line">
          <span class="cabana-swatch cabana-swatch--grey" /> settings in force{' '}
          <span class="cabana-swatch cabana-swatch--prep" /> after these settings · shaded: no
          tracked position · the {PREVIEW_S} s with the most untracked frames
        </p>
        <canvas
          ref={(el) => {
            canvas = el;
            ro.observe(el);
          }}
          class="cabana-prep-canvas"
          style={{ height: `${H}px` }}
          data-testid="prep-preview"
        />
        <Show when={error()}>{(m) => <StatusNote tone="critical">{m()}</StatusNote>}</Show>
      </Show>
    </Dialog>
  );
};
