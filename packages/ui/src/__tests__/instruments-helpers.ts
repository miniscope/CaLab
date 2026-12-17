import { afterEach } from 'vitest';
import { render } from 'solid-js/web';
import type { JSX } from 'solid-js';

let dispose: (() => void) | undefined;

/** Remove what `mount` rendered. */
export function unmount(): void {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
}

/** Call once per test file: unmounts what `mount` rendered after each test. */
export function cleanupAfterEach(): void {
  afterEach(unmount);
}

export function mount(fn: () => JSX.Element): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(fn, host);
  return host;
}

export const q = <T extends Element = HTMLElement>(host: Element, sel: string) =>
  host.querySelector<T>(sel)!;
