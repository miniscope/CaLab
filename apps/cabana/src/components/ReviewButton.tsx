import type { Component } from 'solid-js';
import { opened, session } from '../lib/project-store.ts';
import { markReviewed, reviewed, type ReviewBox } from '../lib/review-marks.ts';

/** Marks one Data visualization box of the open session reviewed; shows when it is. */
export const ReviewButton: Component<{ box: ReviewBox }> = (p) => {
  const done = () => {
    const pr = opened();
    const s = session();
    return !!pr && !!s && reviewed(pr.folder.rootName, s.session).includes(p.box);
  };
  return (
    <button
      type="button"
      class="btn-secondary btn-small"
      data-testid={`review-${p.box}`}
      disabled={done()}
      onClick={() => {
        const pr = opened();
        const s = session();
        if (pr && s) markReviewed(pr.folder.rootName, s.session, p.box);
      }}
    >
      {done() ? 'Reviewed ✓' : 'Mark reviewed'}
    </button>
  );
};
