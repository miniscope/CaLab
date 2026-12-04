import { describe, expect, it } from 'vitest';
import {
  SESSION_BOUNDARY_COLOR,
  drawSessionBoundary,
  sessionBoundaryColor,
} from '../chart/session-boundary.ts';
import { OKABE_ITO } from '../palette.ts';

/** A canvas context that records what is drawn. */
function recorder() {
  const calls: { op: string; args: unknown[]; lineWidth: number; fillStyle: unknown }[] = [];
  const ctx = {
    lineWidth: 0,
    fillStyle: '' as unknown,
    strokeStyle: '' as unknown,
    font: '',
    textAlign: '',
    textBaseline: '',
    measureText: (t: string) => ({ width: t.length * 5 }),
  } as Record<string, unknown>;
  for (const op of [
    'save',
    'restore',
    'setLineDash',
    'beginPath',
    'moveTo',
    'lineTo',
    'stroke',
    'fillText',
  ])
    ctx[op] = (...args: unknown[]) =>
      calls.push({ op, args, lineWidth: ctx.lineWidth as number, fillStyle: ctx.fillStyle });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('drawSessionBoundary', () => {
  it('draws a thin grey line with the session name at its top', () => {
    const { ctx, calls } = recorder();
    drawSessionBoundary(ctx, 50, 10, 100, { label: '10_43_21' }, 2);
    const stroke = calls.find((c) => c.op === 'stroke')!;
    expect(stroke.lineWidth).toBe(2);
    expect(calls.find((c) => c.op === 'moveTo')!.args).toEqual([50, 10]);
    expect(calls.find((c) => c.op === 'lineTo')!.args).toEqual([50, 110]);
    const text = calls.filter((c) => c.op === 'fillText');
    expect(text.map((c) => c.args[0])).toEqual(['10_43_21']);
    expect(text[0].args.slice(1)).toEqual([56, 14]);
    expect(text[0].fillStyle).toBe(SESSION_BOUNDARY_COLOR);
  });

  it('draws a flagged boundary thicker in its colour with a "!"', () => {
    const { ctx, calls } = recorder();
    drawSessionBoundary(ctx, 50, 0, 100, { tone: 'failed' }, 1);
    expect(calls.find((c) => c.op === 'stroke')!.lineWidth).toBe(2);
    const text = calls.filter((c) => c.op === 'fillText');
    expect(text.map((c) => c.args[0])).toEqual(['!']);
    expect(text[0].fillStyle).toBe(OKABE_ITO.vermillion);
  });

  it('colours by tone', () => {
    expect(sessionBoundaryColor(undefined)).toBe(SESSION_BOUNDARY_COLOR);
    expect(sessionBoundaryColor('ok')).toBe(SESSION_BOUNDARY_COLOR);
    expect(sessionBoundaryColor('warning')).toBe(OKABE_ITO.orange);
  });
});
