/**
 * Bring a setup page control into view: open every fold around it, scroll it to the middle of
 * the window (clear of the sticky run bar) and focus it. Instant under reduced motion.
 */

/** Scroll to the setup page's field at `pointer` (settings or the Data card) and focus it. */
export function showField(pointer: string): void {
  revealControl(
    ['setup-settings', 'setup-data']
      .map((id) => `[data-testid="${id}"] [data-pointer="${pointer}"]`)
      .join(', '),
  );
}

/** Scroll to the first element matching `selector` and focus it, or the control inside it. */
export function revealControl(selector: string): void {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return;
  for (
    let fold = el.closest('details');
    fold;
    fold = fold.parentElement?.closest('details') ?? null
  )
    fold.open = true;
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView?.({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  const control = el.matches('input, select, button')
    ? el
    : el.querySelector<HTMLElement>('input, select, button');
  control?.focus({ preventScroll: true });
}
