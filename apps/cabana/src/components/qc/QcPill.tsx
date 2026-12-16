import type { Component } from 'solid-js';
import { Show } from 'solid-js';
import { Badge } from '@calab/ui';
import { reviewState, type QcGroup } from '../../lib/qc-review.ts';
import { resultSummary, type CheckRow } from './QcFrame.tsx';

/**
 * A box's QC pill: the review state once a review ended (reviewed, or continued with problems),
 * else the computed result. A blue pill beside it counts corrections in force.
 */
export const QcPill: Component<{
  group: QcGroup;
  label: string;
  rows: readonly CheckRow[];
  corrections?: number;
  onOpen: () => void;
  testid: string;
}> = (p) => {
  const summary = () => resultSummary(p.rows);
  const state = () => reviewState(p.group);
  const tone = () =>
    state() === 'reviewed'
      ? 'ok'
      : state() === 'continued'
        ? 'warning'
        : summary().worst === 'pass'
          ? 'ok'
          : summary().worst === 'warn'
            ? 'warning'
            : 'critical';
  const text = () =>
    state() === 'reviewed'
      ? 'reviewed ✓'
      : state() === 'continued'
        ? `continued with ${summary().text}`
        : summary().text;
  return (
    <>
      <Badge tone={tone()} onClick={() => p.onOpen()} testid={p.testid}>
        {p.label}: {text()}
      </Badge>
      <Show when={(p.corrections ?? 0) > 0}>
        <Badge tone="accent" onClick={() => p.onOpen()} testid={`${p.testid}-corrections`}>
          {p.corrections} {p.corrections === 1 ? 'correction' : 'corrections'}
        </Badge>
      </Show>
    </>
  );
};
