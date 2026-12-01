import type { JSX } from 'solid-js';
import { QC_STATUS_LABEL, type QcStatus } from '../lib/qc-view.ts';

/** Colour of a QC status on the light panel (status tokens; unmeasured is the neutral mark). */
export const QC_STATUS_COLOR: Record<QcStatus, string> = {
  pass: 'var(--status-ok)',
  fail: 'var(--status-critical)',
  unmeasured: 'var(--mark-neutral)',
};

/** A fail that is only provisional (before Extract's QC): the critical colour washed toward grey. */
export const QC_PROVISIONAL_COLOR =
  'color-mix(in srgb, var(--status-critical) 40%, var(--mark-neutral))';

/** The status colour, muted for a provisional fail. */
export function qcStatusColor(status: QcStatus, provisional: boolean): string {
  return provisional && status === 'fail' ? QC_PROVISIONAL_COLOR : QC_STATUS_COLOR[status];
}

/**
 * One status mark: a dot (pass), a diamond (fail; hollow and muted while provisional) or a hollow ring
 * (not measured), with its label for assistive tech.
 */
export function QcDot(props: {
  status: QcStatus;
  title?: string;
  provisional?: boolean;
}): JSX.Element {
  const prov = () => props.provisional === true && props.status === 'fail';
  const label = () => (prov() ? 'fail (provisional)' : QC_STATUS_LABEL[props.status]);
  return (
    <span
      class={`cala-qc-dot cala-qc-dot--${props.status}`}
      classList={{ 'cala-qc-dot--provisional': prov() }}
      role="img"
      aria-label={label()}
      title={props.title ?? label()}
      data-status={props.status}
      data-provisional={prov() ? 'true' : undefined}
    />
  );
}
