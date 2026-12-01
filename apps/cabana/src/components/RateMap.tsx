import type { Component } from 'solid-js';
import { createEffect } from 'solid-js';
import { VIRIDIS_LUT } from '@calab/ui/chart';
import { mapPixels } from '../lib/place-view-model.ts';

export interface RateMapProps {
  /** One rate map, `ny` rows of `nx` bins, activity per second; NaN at invalid bins (drawn grey). */
  map: ArrayLike<number>;
  nx: number;
  ny: number;
  /** The colour range: 0 maps to the first colour, `hi` to the last. Declared by the caller. */
  hi: number;
  /** Displayed width, CSS px (the height follows the grid). */
  width: number;
  label: string;
  testid?: string;
  onClick?: () => void;
}

/** A rate map as a canvas of `nx` by `ny` pixels scaled up without smoothing, y up. */
export const RateMap: Component<RateMapProps> = (props) => {
  let canvas: HTMLCanvasElement | undefined;
  createEffect(() => {
    if (!canvas) return;
    canvas.width = props.nx;
    canvas.height = props.ny;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const px = mapPixels(props.map, props.nx, props.ny, 0, props.hi, VIRIDIS_LUT);
    ctx.putImageData(new ImageData(px, props.nx, props.ny), 0, 0);
  });
  return (
    <canvas
      ref={canvas}
      class="ratemap"
      role="img"
      aria-label={props.label}
      data-testid={props.testid}
      style={{ width: `${props.width}px`, height: `${(props.width * props.ny) / props.nx}px` }}
      onClick={() => props.onClick?.()}
    />
  );
};
