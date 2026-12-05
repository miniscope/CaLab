import type { JSX } from 'solid-js';
import { Icon } from '@calab/ui';

/**
 * A frame transport: play/pause, a frame slider and a readout (the children). Shared by the Raw
 * file tab and the factors inspector; the caller owns playback and the frame.
 */
export function Transport(props: {
  playing: boolean;
  onToggle: () => void;
  /** Play cannot start (the button is disabled; `playTitle` says why). */
  playDisabled?: boolean;
  /** The play button's tooltip while paused (default "Play"). */
  playTitle?: string;
  min: number;
  max: number;
  value: number;
  /** The slider moved to frame `v`. */
  onScrub: (v: number) => void;
  class: string;
  playTestid?: string;
  sliderTestid?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <div class={props.class}>
      <button
        type="button"
        class="btn-secondary btn-small cala-viewer__play"
        aria-label={props.playing ? 'Pause' : 'Play'}
        title={props.playing ? 'Pause' : (props.playTitle ?? 'Play')}
        disabled={props.playDisabled}
        onClick={() => props.onToggle()}
        data-testid={props.playTestid}
      >
        <Icon name={props.playing ? 'pause' : 'play'} size={14} />
      </button>
      <input
        type="range"
        class="cala-slider"
        aria-label="Frame"
        min={props.min}
        max={props.max}
        step="1"
        value={props.value}
        onInput={(e) => props.onScrub(Number(e.currentTarget.value))}
        data-testid={props.sliderTestid}
      />
      {props.children}
    </div>
  );
}
