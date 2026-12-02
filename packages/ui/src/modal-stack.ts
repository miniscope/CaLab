/**
 * The open modal windows (`Dialog`, `Drawer`), newest last. Escape closes only the newest, so a
 * dialog opened from a drawer or another dialog closes on its own.
 */
const stack: symbol[] = [];

/** Register a modal window; returns its token. */
export function pushModal(): symbol {
  const t = Symbol('modal');
  stack.push(t);
  return t;
}

/** Unregister a modal window. */
export function popModal(t: symbol): void {
  const i = stack.indexOf(t);
  if (i >= 0) stack.splice(i, 1);
}

/** True when `t` is the newest open modal window. */
export const isTopModal = (t: symbol): boolean => stack[stack.length - 1] === t;
