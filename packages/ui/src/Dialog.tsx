import { Show, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { isTopModal, popModal, pushModal } from './modal-stack.ts';

/** Title-bar tint of a dialog: `qc` (amber, checks), `prep` (purple, preprocessing) or plain. */
export type DialogTone = 'neutral' | 'qc' | 'prep';

export interface DialogProps {
  /** The dialog's title; also its accessible name. */
  title: string;
  /** Called by Escape, the scrim and the close button. A draft in the body is not applied. */
  onClose: () => void;
  tone?: DialogTone;
  /** Chips after the title (counts, the state of the section). */
  chips?: JSX.Element;
  /** Controls at the right of the title bar, before Close (an `Actions ▾` menu). */
  actions?: JSX.Element;
  /** A line under the title bar (what the actions do). */
  note?: JSX.Element;
  /** A section list on the left; the body fills the rest. */
  nav?: JSX.Element;
  /** A column on the right of the body (the controls next to a plot). */
  aside?: JSX.Element;
  /** Show the close control as a small × (tooltip "Close") instead of a "Close" text button. */
  closeIcon?: boolean;
  /** Buttons along the bottom edge (Apply, Discard). */
  footer?: JSX.Element;
  /** `wide` fills most of the window (plots); default is a form-width window. */
  size?: 'default' | 'wide';
  children: JSX.Element;
  testid?: string;
}

/**
 * A modal window over the page. On open, focus moves to its close button; on close it returns
 * to the element that had it. Escape (when it is the newest modal window) and a click on the scrim close it. The dialog owns no state:
 * a draft edited inside it is the caller's, applied only by the caller's own Apply.
 */
export function Dialog(p: DialogProps): JSX.Element {
  let closeBtn!: HTMLButtonElement;
  const opener = document.activeElement as HTMLElement | null;
  const token = pushModal();
  const onKey = (e: KeyboardEvent) => {
    // A menu inside the dialog uses Escape to close itself (it marks the key as handled).
    if (e.key === 'Escape' && !e.defaultPrevented && isTopModal(token)) p.onClose();
  };
  onMount(() => {
    closeBtn.focus();
    document.addEventListener('keydown', onKey);
  });
  onCleanup(() => {
    document.removeEventListener('keydown', onKey);
    popModal(token);
    opener?.focus?.();
  });
  return (
    <Portal>
      <div class="dialog-scrim" onClick={() => p.onClose()}>
        <div
          class={`dialog dialog--${p.tone ?? 'neutral'} dialog--${p.size ?? 'default'}`}
          role="dialog"
          aria-modal="true"
          aria-label={p.title}
          data-testid={p.testid}
          onClick={(e) => e.stopPropagation()}
        >
          <header class="dialog__head">
            <h2 class="dialog__title">{p.title}</h2>
            <Show when={p.chips}>
              <div class="dialog__chips">{p.chips}</div>
            </Show>
            <div class="dialog__actions">
              {p.actions}
              <button
                ref={closeBtn}
                type="button"
                class={p.closeIcon ? 'close-x' : 'btn-secondary btn-small'}
                aria-label={p.closeIcon ? 'Close' : undefined}
                title={p.closeIcon ? 'Close' : undefined}
                data-testid={p.testid ? `${p.testid}-close` : undefined}
                onClick={() => p.onClose()}
              >
                {p.closeIcon ? '×' : 'Close'}
              </button>
            </div>
          </header>
          <Show when={p.note}>
            <p class="dialog__note">{p.note}</p>
          </Show>
          <div class="dialog__main">
            <Show when={p.nav}>
              <nav class="dialog__nav">{p.nav}</nav>
            </Show>
            <div class="dialog__body">{p.children}</div>
            <Show when={p.aside}>
              <aside class="dialog__aside">{p.aside}</aside>
            </Show>
          </div>
          <Show when={p.footer}>
            <footer class="dialog__footer">{p.footer}</footer>
          </Show>
        </div>
      </div>
    </Portal>
  );
}
