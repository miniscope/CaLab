/** A uPlot plugin that draws the session boundaries of a run over several sessions. */

import type uPlot from 'uplot';
import { drawVerticalMarker } from './vertical-marker-plugin.ts';

/** Colour of session boundary lines, in the trace views and the raster. */
export const SESSION_BOUNDARY_COLOR = 'rgba(150, 150, 150, 0.9)';

/** A session start on the time axis (seconds), with its label. */
export interface SessionBoundary {
  time: number;
  label: string;
}

/** The short name of session stream `ref` (`<session>/<stream>`): its session part. */
export function sessionLabel(ref: string): string {
  const slash = ref.lastIndexOf('/');
  return slash > 0 ? ref.slice(0, slash) : ref;
}

/** Draws a dashed line, labelled with the session, at each boundary `get()` returns. */
export function sessionBoundaryPlugin(get: () => readonly SessionBoundary[]): uPlot.Plugin {
  return {
    hooks: {
      draw(u: uPlot) {
        for (const b of get())
          drawVerticalMarker(u, b.time, {
            stroke: SESSION_BOUNDARY_COLOR,
            labelColor: SESSION_BOUNDARY_COLOR,
            label: b.label,
            dash: [4, 3],
          });
      },
    },
  };
}
