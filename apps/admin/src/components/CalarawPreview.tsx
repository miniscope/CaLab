// A decoded CALARAW chunk: mean image and first frame, plus any disagreement
// between the chunk header and what the row declares. Used by the Shares and
// Legacy donations drawers.

import { type JSX, Show, createEffect } from 'solid-js';
import type { DonationPreview, StretchedImage } from '../lib/donations.ts';

function ImageCanvas(props: {
  label: string;
  image: StretchedImage;
  width: number;
  height: number;
}): JSX.Element {
  let canvas!: HTMLCanvasElement;
  createEffect(() => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(new ImageData(props.image.rgba, props.width, props.height), 0, 0);
  });
  return (
    <figure class="donation-preview__fig">
      <canvas
        ref={canvas}
        class="donation-preview__canvas"
        width={props.width}
        height={props.height}
        role="img"
        aria-label={props.label}
      />
      <figcaption>
        {props.label} (range {Math.round(props.image.min)} to {Math.round(props.image.max)})
      </figcaption>
    </figure>
  );
}

export function CalarawPreview(props: { preview: DonationPreview }): JSX.Element {
  const p = () => props.preview;
  return (
    <>
      <Show when={p().mismatches.length > 0}>
        <div class="banner banner--warn" role="alert">
          The chunk header disagrees with the declared metadata: {p().mismatches.join('; ')}
        </div>
      </Show>
      <p class="note">
        Frames {p().header.firstFrame} to {p().header.firstFrame + p().header.frames - 1} of{' '}
        {p().header.totalFrames}, {p().width} x {p().height}, {8 * p().header.bytesPerPixel}
        -bit. Contrast stretched min to max.
      </p>
      <div class="donation-preview">
        <ImageCanvas
          label={`Mean of ${p().header.frames} frames`}
          image={p().mean}
          width={p().width}
          height={p().height}
        />
        <ImageCanvas label="First frame" image={p().first} width={p().width} height={p().height} />
      </div>
    </>
  );
}
