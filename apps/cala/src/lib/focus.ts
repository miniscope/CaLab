/**
 * Put keyboard focus on the page's title when the control that had it left the page (a Run
 * button that switched pages is gone, so focus would sit on `body`). Does nothing when focus is
 * already somewhere in the page, so it never takes it from a control the user moved to.
 */
export function focusPageTitle(doc: Document = document): void {
  const active = doc.activeElement;
  if (active && active !== doc.body) return;
  const title = doc.querySelector<HTMLElement>('h1');
  if (!title) return;
  title.tabIndex = -1;
  title.focus({ preventScroll: true });
}
