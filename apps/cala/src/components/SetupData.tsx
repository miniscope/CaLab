/**
 * The setup page's Data card: what is open, as a picture and a few facts. The first frame of the
 * first session (raw, on the full range of its bit depth, with a scale bar and the footprint's
 * size at the image's scale), then the sessions, frames, recording length, frame rate with its
 * source, field of view and microscope. A value that is assumed or not set is labelled so. The
 * frame rate override sits under the facts for every recording (a file's rate can be wrong, and
 * rates vary between microscope setups), marked while a recording without a rate leaves it empty.
 */
import { createEffect, createMemo, For, Show, type JSX } from 'solid-js';
import { FactTile, ProgressBar, ProvenanceBadge, SegmentedBar, StatusNote } from '@calab/ui';
import type { FrameSourceInfo } from '../lib/frame-source.ts';
import { frameTimesFallbackText, frameTimesFallbacks } from '../lib/frame-times-fallback.ts';
import type { PlannedSession } from '../lib/multi-run.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import type { ProbeProgress } from '../workers/frame-types.ts';
import { assumedScopeLabel } from '../lib/param-layers.ts';
import { assumedPreset } from '../params/presets.ts';
import { assumedShort, scaleBar } from '../lib/scale-bar.ts';
import { FPS_OVERRIDE_POINTER, fmtClock } from '../lib/setup-view.ts';
import { createDownloadProgress, DownloadStatus } from './DownloadStatus.tsx';
import { NeuronSketch } from './NeuronSketch.tsx';
import { FpsOverrideField } from './RunSettings.tsx';

import type { ProbeThumb } from '../lib/probe-thumb.ts';

export function paintThumb(canvas: HTMLCanvasElement, t: ProbeThumb): void {
  canvas.width = t.width;
  canvas.height = t.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rgba = new Uint8ClampedArray(t.width * t.height * 4);
  for (let i = 0; i < t.gray.length; i++) {
    rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = t.gray[i];
    rgba[4 * i + 3] = 255;
  }
  ctx.putImageData(new ImageData(rgba, t.width, t.height), 0, 0);
}

export interface SetupDataProps {
  /** The project's sessions, in table order. */
  sessions: readonly PlannedSession[];
  /** The sessions are still being read. */
  loading: boolean;
  /** The project is a live stream. */
  live: boolean;
  /** How far reading the sessions has got (null: not reading, or no file opened yet). */
  progress?: ProbeProgress | null;
  pipeline: PipelineStore;
  /** A field starts or stops holding text that is not a valid value (`ParamForm.onInvalid`). */
  onInvalid?: (pointer: string, message: string | null) => void;
}

const FPS_SOURCE: Record<FrameSourceInfo['fpsSource'], string> = {
  timestamps: 'from timeStamps.csv',
  metadata: 'from metaData.json',
  none: '',
  live: 'from the live source',
};

/** The badge's tooltip for a microscope source (`preset:`, `detected:`, `assumed:`, else edited). */
function scopeTitle(source: string): string {
  if (source.startsWith('assumed:')) return 'Not identified from the recording: assumed';
  if (source.startsWith('detected:')) return 'Read from the recording';
  return source.startsWith('preset:') ? 'Picked as a microscope preset' : 'Set on this page';
}

/** The one value all of `xs` share, or null when they differ or there are none. */
function shared<T>(xs: T[]): T | null {
  return xs.length > 0 && xs.every((x) => x === xs[0]) ? xs[0] : null;
}

/** The Data card of the setup page: the first frame and the facts of what is open. */
export function SetupData(props: SetupDataProps): JSX.Element {
  const infos = createMemo(() =>
    props.sessions.map((s) => s.info).filter((i): i is FrameSourceInfo => i !== null),
  );
  const first = () => props.sessions.find((s) => s.info && s.thumb && s.thumb.height > 0) ?? null;
  const size = () => shared(infos().map((i) => `${i.width} × ${i.height}`));
  const width = () => shared(infos().map((i) => i.width)) ?? 0;
  const frames = () => infos().reduce((a, i) => a + i.frameCount, 0);
  /** The frame rate override in force, Hz (null: none). */
  const override = (): number | null => {
    const v = props.pipeline.params.value(FPS_OVERRIDE_POINTER);
    return typeof v === 'number' && v > 0 ? v : null;
  };
  /** A session's frame rate for the run: the override, else its files'. */
  const rateOf = (i: FrameSourceInfo): number | null => override() ?? i.fps;
  const fps = () => shared(infos().map((i) => rateOf(i)));
  const fpsSource = () => shared(infos().map((i) => i.fpsSource));
  /** A session's files record no frame rate (a live source reports its own when it connects). */
  const fpsMissing = () => !props.live && infos().some((i) => !(i.fps && i.fps > 0));
  /** The recording's length, s (null: a session has no frame rate). */
  const seconds = (): number | null => {
    let total = 0;
    for (const i of infos()) {
      const rate = rateOf(i);
      if (!rate) return null;
      total += i.frameCount / rate;
    }
    return total;
  };
  const allRead = () => infos().length === props.sessions.length && infos().length > 0;
  const plan = () => props.pipeline.params.diameter(width());
  const preset = () => props.pipeline.params.preset();
  const detected = () => props.pipeline.params.detectedInForce();
  const assumed = () => plan().source === 'assumed';
  /** The microscope's name and where it comes from: a picked preset, the recording's, or the assumed one. */
  const scope = (): { name: string; source: string } | null => {
    const pr = preset();
    if (pr) return { name: pr.label, source: `preset:${pr.id}` };
    const d = detected();
    if (d) return { name: d.preset.label, source: `detected:${d.preset.id}` };
    if (assumed()) return { name: assumedScopeLabel(), source: `assumed:${assumedPreset().id}` };
    return plan().umPerPx !== null ? { name: 'Custom optics', source: 'ui' } : null;
  };
  const device = () => shared(infos().map((i) => i.device?.deviceType ?? ''));
  const failed = () => props.sessions.filter((s) => s.error);
  /** One line per session whose `timeStamps.csv` rows differ from its frames. */
  const timeFallbacks = createMemo(() =>
    props.sessions.flatMap((s) =>
      frameTimesFallbacks(s.info).map((f) => ({
        ...f,
        session: props.sessions.length > 1 ? s.candidate.name : null,
      })),
    ),
  );

  const download = createDownloadProgress(() => props.loading && !props.live);

  let canvas: HTMLCanvasElement | undefined;
  createEffect(() => {
    const t = first()?.thumb;
    if (!t || !canvas) return;
    paintThumb(canvas, t);
  });
  /** The scale bar and the footprint circle of the pictured session, as shares of its width. */
  const marks = () => {
    const s = first();
    if (!s?.info) return null;
    const d = props.pipeline.params.diameter(s.info.width);
    return {
      bar: scaleBar(
        s.info.width,
        d.umPerPx === null ? null : { umPerPx: d.umPerPx, assumed: d.source === 'assumed' },
      ),
      footprint: d.issues.length > 0 ? null : d.px / s.info.width,
    };
  };

  return (
    <section class="cala-setup__data" aria-label="Data" data-testid="setup-data">
      <figure class="cala-setup__thumb" data-testid="setup-thumb">
        <Show
          when={first()}
          fallback={
            <div class="cala-setup__thumb-empty">
              <NeuronSketch />
              <span>
                {props.live
                  ? 'Live stream: frames arrive when the run starts.'
                  : props.loading
                    ? 'Reading the first frame…'
                    : 'No preview of this recording.'}
              </span>
              <Show when={props.loading && props.progress}>
                {(p) => (
                  <ProgressBar
                    class="cala-setup__open-progress"
                    testid="open-progress"
                    fraction={p().total > 0 ? p().opened / p().total : 0}
                    showPct={false}
                    label={
                      <>
                        {p().sessions > 1 ? `Session ${p().session + 1} of ${p().sessions}: ` : ''}
                        {p().opened} of {p().total} video files opened
                      </>
                    }
                  />
                )}
              </Show>
              <Show when={props.loading && !props.live}>
                <DownloadStatus progress={download} />
              </Show>
            </div>
          }
        >
          {(s) => (
            <>
              <div
                class="cala-setup__thumb-image"
                style={{ 'aspect-ratio': `${s().thumb!.width} / ${s().thumb!.height}` }}
              >
                <canvas ref={canvas} aria-label="First frame of the recording" role="img" />
                <Show when={marks()}>
                  {(m) => (
                    <div class="cala-setup__thumb-marks" aria-hidden="true">
                      <Show when={m().bar}>
                        {(b) => (
                          <span
                            class="cala-setup__scalebar"
                            style={{ width: `${b().fraction * 100}%` }}
                          >
                            <i />
                            {b().label.split(' · ')[0]}
                          </span>
                        )}
                      </Show>
                      <Show when={m().footprint}>
                        {(f) => (
                          <span class="cala-setup__fpmark">
                            <i style={{ width: `${f() * 100}%` }} />
                            footprint
                          </span>
                        )}
                      </Show>
                    </div>
                  )}
                </Show>
              </div>
              <figcaption>
                First frame{props.sessions.length > 1 ? ` of ${s().stream}` : ''}, raw, full range
              </figcaption>
            </>
          )}
        </Show>
      </figure>
      <div class="cala-setup__facts">
        <div class="cala-source-line">
          <span class="cala-mode" data-testid="source-mode">
            {props.live ? 'Live stream' : 'Recording'}
          </span>
          {props.live ? 'Camera paced' : 'Automatic motion crop'}
        </div>
        <div class="fact-tiles">
          <FactTile
            label="Sessions"
            value={props.sessions.length}
            note={failed().length > 0 ? `${failed().length} could not be read` : undefined}
            tone={failed().length > 0 ? 'critical' : undefined}
            testid="fact-sessions"
          />
          <FactTile
            label="Frames"
            value={allRead() ? frames().toLocaleString() : undefined}
            note={props.live ? 'unbounded (live)' : undefined}
            testid="fact-frames"
          />
          <FactTile
            label="Length"
            value={allRead() && seconds() !== null ? fmtClock(seconds()!) : undefined}
            note={
              !allRead() ? undefined : seconds() === null ? 'needs a frame rate' : 'of recording'
            }
            testid="fact-length"
          />
          <FactTile
            label="Frame rate"
            value={
              fps() ? (
                <>
                  {Number(fps()!.toFixed(2))} <small>Hz</small>
                </>
              ) : fpsSource() === 'none' ? (
                'unknown'
              ) : undefined
            }
            note={
              override() !== null
                ? 'override, set below'
                : fpsSource() === 'none'
                  ? "the files don't record it"
                  : fps()
                    ? FPS_SOURCE[fpsSource() ?? 'none']
                    : infos().length > 1
                      ? 'differs between sessions'
                      : undefined
            }
            tone={fpsMissing() && override() === null ? 'critical' : undefined}
            testid="fact-fps"
          />
          <FactTile
            label="Field of view"
            value={
              size() ? (
                <>
                  {size()} <small>px</small>
                </>
              ) : undefined
            }
            note={
              !size()
                ? infos().length > 1
                  ? 'differs between sessions'
                  : undefined
                : plan().umPerPx !== null
                  ? `${Math.round(infos()[0].width * plan().umPerPx!)} × ${Math.round(infos()[0].height * plan().umPerPx!)} µm${assumed() ? ` (assumed ${assumedShort()})` : ''}`
                  : 'µm per pixel not set'
            }
            tone={size() && plan().sensorMismatch ? 'warning' : undefined}
            title={(size() && plan().sensorMismatch) || undefined}
            testid="fact-fov"
          />
          <FactTile
            label="Microscope"
            value={scope() ? <span class="cala-setup__scope">{scope()!.name}</span> : undefined}
            note={
              scope() ? (
                <>
                  {plan().umPerPx !== null ? `${plan().umPerPx!.toPrecision(3)} µm/px` : ''}
                  <ProvenanceBadge
                    source={scope()!.source}
                    title={scopeTitle(scope()!.source)}
                    testid="fact-scope-source"
                  />
                </>
              ) : device() ? (
                `not set; the files name ${device()}`
              ) : (
                'not set'
              )
            }
            tone={!scope() || assumed() ? 'warning' : undefined}
            testid="fact-scope"
          />
        </div>
        <Show when={timeFallbacks().length > 0}>
          <div class="cala-setup__warnings" data-testid="timestamp-fallback">
            <For each={timeFallbacks()}>
              {(f) => <StatusNote>{frameTimesFallbackText(f)}</StatusNote>}
            </For>
          </div>
        </Show>
        {/* Once the sessions are read: an edit made while the project opens is not kept. */}
        <Show when={!props.loading || props.live}>
          <FpsOverrideField
            pipeline={props.pipeline}
            missing={fpsMissing()}
            live={props.live}
            onInvalid={(ptr, m) => props.onInvalid?.(ptr, m)}
          />
        </Show>
        <Show when={props.sessions.length > 1 && allRead()}>
          <div class="cala-setup__share">
            <SegmentedBar
              label="Frames per session"
              total={frames()}
              format={(v) => `${v.toLocaleString()} frames`}
              parts={props.sessions.map((s, i) => ({
                id: s.stream,
                label: s.stream,
                value: s.info?.frameCount ?? 0,
                color: i % 2 === 0 ? 'var(--ink-2)' : 'var(--mark-neutral)',
              }))}
            />
            <span class="cala-muted">Frames per session, in order</span>
          </div>
        </Show>
      </div>
    </section>
  );
}
