import { For, createSignal, onCleanup, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';

/** How a toast reads: a success, a neutral note, or a warning. Errors stay inline (`StatusNote`). */
export type ToastTone = 'ok' | 'info' | 'warning';

interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
}

const [items, setItems] = createSignal<ToastItem[]>([]);
const timers = new Map<number, ReturnType<typeof setTimeout>>();
let next = 1;

/** Remove toast `id` and clear its timer. */
export function dismissToast(id: number): void {
  const t = timers.get(id);
  if (t !== undefined) clearTimeout(t);
  timers.delete(id);
  setItems((xs) => xs.filter((x) => x.id !== id));
}

/**
 * Show a short message in the page's {@link ToastHost} for `durationMs` (default 4 s), or until
 * dismissed. Returns its id. Without a mounted host the message is not shown.
 */
export function showToast(
  text: string,
  opts: { tone?: ToastTone; durationMs?: number } = {},
): number {
  const id = next++;
  setItems((xs) => [...xs, { id, text, tone: opts.tone ?? 'ok' }]);
  timers.set(
    id,
    setTimeout(() => dismissToast(id), opts.durationMs ?? 4000),
  );
  return id;
}

/** The toasts shown now, oldest first (for tests and hosts). */
export const toasts = items;

/**
 * Where toasts appear: a polite live region at the bottom of the window. Mount one per page;
 * unmounting it drops every toast and clears their timers.
 */
export function ToastHost(): JSX.Element {
  onCleanup(() => {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    setItems([]);
  });
  return (
    <Portal>
      <div class="toast-host" role="status" aria-live="polite" data-testid="toast-host">
        <For each={items()}>
          {(t) => (
            <div class={`toast toast--${t.tone}`} data-testid="toast">
              <span class="toast__text">{t.text}</span>
              <button
                type="button"
                class="toast__close"
                aria-label="Dismiss"
                onClick={() => dismissToast(t.id)}
              >
                ×
              </button>
            </div>
          )}
        </For>
      </div>
    </Portal>
  );
}
