/**
 * Session boundaries on a time axis: where one recording session ends and the next begins in a
 * run over several sessions. One look in every app: a thin mid-grey line, an optional session
 * name at its top, and a flagged boundary drawn thicker in its warning or failure colour with a
 * "!" at the top.
 */
import type uPlot from 'uplot';
import { OKABE_ITO } from '../palette.ts';

/** How a boundary is judged: unflagged (default), a warning, or a failure. */
export type SessionBoundaryTone = 'ok' | 'warning' | 'failed';

/** A session boundary at time `t` (the x-axis unit of the chart, usually seconds). */
export interface SessionBoundaryMark {
  t: number;
  /** The session that starts here, written at the top of the line. */
  label?: string;
  tone?: SessionBoundaryTone;
}

/** Colour of an unflagged boundary: a mid grey that reads on the light and dark theme. */
export const SESSION_BOUNDARY_COLOR = '#8a8a8a';

/** Colour of a boundary line of `tone`. */
export function sessionBoundaryColor(tone: SessionBoundaryTone | undefined): string {
  if (tone === 'failed') return OKABE_ITO.vermillion;
  if (tone === 'warning') return OKABE_ITO.orange;
  return SESSION_BOUNDARY_COLOR;
}

/**
 * Draws one boundary as a vertical line at canvas x `x` from `top` over `height`. `px` is the
 * canvas pixels per CSS pixel of `ctx`'s current transform (devicePixelRatio for a uPlot canvas,
 * 1 for a context already scaled to CSS pixels). Saves and restores the context.
 */
export function drawSessionBoundary(
  ctx: CanvasRenderingContext2D,
  x: number,
  top: number,
  height: number,
  mark: Pick<SessionBoundaryMark, 'label' | 'tone'>,
  px: number,
): void {
  const flagged = mark.tone === 'warning' || mark.tone === 'failed';
  const colour = sessionBoundaryColor(mark.tone);
  ctx.save();
  ctx.setLineDash([]);
  ctx.strokeStyle = colour;
  ctx.lineWidth = (flagged ? 2 : 1) * px;
  ctx.beginPath();
  ctx.moveTo(x, top);
  ctx.lineTo(x, top + height);
  ctx.stroke();
  ctx.fillStyle = colour;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  let textX = x + 3 * px;
  if (flagged) {
    ctx.font = `bold ${11 * px}px sans-serif`;
    ctx.fillText('!', textX, top + 2 * px);
    textX += ctx.measureText('! ').width;
  }
  if (mark.label) {
    ctx.font = `${10 * px}px sans-serif`;
    ctx.fillText(mark.label, textX, top + 2 * px);
  }
  ctx.restore();
}

/** A uPlot plugin drawing the boundaries `marks()` returns (those inside the plot only). */
export function sessionBoundaryPlugin(marks: () => readonly SessionBoundaryMark[]): uPlot.Plugin {
  return {
    hooks: {
      draw: (u) => {
        for (const m of marks()) {
          const x = u.valToPos(m.t, 'x', true);
          if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) continue;
          drawSessionBoundary(u.ctx, x, u.bbox.top, u.bbox.height, m, devicePixelRatio);
        }
      },
    },
  };
}
