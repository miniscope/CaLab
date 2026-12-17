// Stand-ins for the sign-in form tests: Cloudflare's `window.turnstile`, and
// what a visitor does to a form.

import { vi } from 'vitest';
import type { Mock } from 'vitest';
import type { TurnstileApi, TurnstileOptions } from '@calab/community';

type TurnstileWindow = { turnstile?: TurnstileApi };

/** A fake `window.turnstile` and the options of the widget it rendered last. */
export interface FakeTurnstile {
  api: {
    render: Mock<TurnstileApi['render']>;
    reset: Mock<TurnstileApi['reset']>;
    remove: Mock<TurnstileApi['remove']>;
  };
  opts: () => TurnstileOptions;
}

/** `window.turnstile` as Cloudflare's script would set it; widget ids count up from `w1`. */
export function fakeTurnstile(): FakeTurnstile {
  let opts: TurnstileOptions | undefined;
  let rendered = 0;
  const api = {
    render: vi.fn((_el: HTMLElement, o: TurnstileOptions) => {
      opts = o;
      rendered += 1;
      return `w${rendered}`;
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  return { api, opts: () => opts! };
}

/** Put `turnstile.api` where the widget looks for Cloudflare's script. */
export function installTurnstile(turnstile: FakeTurnstile): void {
  (window as unknown as TurnstileWindow).turnstile = turnstile.api;
}

/** Undo `installTurnstile`. */
export function removeTurnstile(): void {
  delete (window as unknown as TurnstileWindow).turnstile;
}

/** Let pending promises and Solid effects run. */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
}

/** Type `email` into the form under `root` and submit it. */
export function submit(root: HTMLElement, email: string): void {
  const input = root.querySelector<HTMLInputElement>('input[type="email"]')!;
  input.value = email;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  root
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}
