// A stand-in for Cloudflare's `window.turnstile` in the tests of this package.

import { vi } from 'vitest';
import type { Mock } from 'vitest';
import type { TurnstileApi, TurnstileOptions } from '../turnstile.ts';

type TurnstileWindow = { turnstile?: TurnstileApi };

/** A fake `window.turnstile`, with the element and options of the widget it rendered last. */
export interface FakeTurnstile {
  api: {
    render: Mock<TurnstileApi['render']>;
    reset: Mock<TurnstileApi['reset']>;
    remove: Mock<TurnstileApi['remove']>;
  };
  host: () => HTMLElement;
  opts: () => TurnstileOptions;
}

/** `window.turnstile` as Cloudflare's script would set it; widget ids count up from `w1`. */
export function fakeTurnstile(): FakeTurnstile {
  let host: HTMLElement | undefined;
  let opts: TurnstileOptions | undefined;
  let rendered = 0;
  const api = {
    render: vi.fn((el: HTMLElement, o: TurnstileOptions) => {
      host = el;
      opts = o;
      rendered += 1;
      return `w${rendered}`;
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  return { api, host: () => host!, opts: () => opts! };
}

/** Put `turnstile.api` where turnstile.ts looks for Cloudflare's script. */
export function installTurnstile(turnstile: FakeTurnstile): void {
  (window as unknown as TurnstileWindow).turnstile = turnstile.api;
}

/** Undo `installTurnstile`. */
export function removeTurnstile(): void {
  delete (window as unknown as TurnstileWindow).turnstile;
}
