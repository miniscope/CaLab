/**
 * Review marks of the Data visualization boxes: which boxes of a session the user has looked
 * through (by Apply or "Mark reviewed" in a box's pop-up). Per-user view state: kept in this
 * browser per project and session, never in the project or a run record. Storage may be
 * missing or blocked; the marks then last for the page only.
 */
import { createSignal } from 'solid-js';

/** The boxes of the Data visualization page, in page order. */
export const REVIEW_BOXES = ['footprints', 'neural', 'arena', 'behavior'] as const;
export type ReviewBox = (typeof REVIEW_BOXES)[number];

const PREFIX = 'cabana-review:';

/** The storage key of one session's marks. */
export const reviewKey = (project: string, session: string): string =>
  `${PREFIX}${project}/${session}`;

const memory = new Map<string, ReviewBox[]>();
const [version, setVersion] = createSignal(0);

function read(key: string): ReviewBox[] {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const v: unknown = JSON.parse(raw);
      if (Array.isArray(v))
        return v.filter((x): x is ReviewBox => REVIEW_BOXES.includes(x as ReviewBox));
    }
  } catch {
    // Storage blocked or the value unreadable: fall back to the page's own copy.
  }
  return memory.get(key) ?? [];
}

/** The reviewed boxes of one session (reactive). */
export function reviewed(project: string, session: string): ReviewBox[] {
  version();
  return read(reviewKey(project, session));
}

/** Mark one box of a session reviewed. */
export function markReviewed(project: string, session: string, box: ReviewBox): void {
  const key = reviewKey(project, session);
  const now = read(key);
  if (now.includes(box)) return;
  const next = REVIEW_BOXES.filter((b) => b === box || now.includes(b));
  memory.set(key, next);
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Kept in `memory` for this page.
  }
  setVersion((v) => v + 1);
}

/** Clear one session's marks. */
export function clearReviewed(project: string, session: string): void {
  const key = reviewKey(project, session);
  memory.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing stored.
  }
  setVersion((v) => v + 1);
}
