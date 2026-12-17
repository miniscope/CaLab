import { onCleanup, onMount, type JSX } from 'solid-js';
import { isTopModal, popModal, pushModal } from './modal-stack.ts';

export interface DrawerProps {
  title: string;
  /** Show the close control as a small × (tooltip "Close") instead of a "Close" text button. */
  closeIcon?: boolean;
  onClose: () => void;
  children: JSX.Element;
}

/**
 * Right-hand detail drawer: Escape (when it is the newest modal window) and the scrim close it;
 * focus moves to its Close button and returns to the opener on close. Styles: `styles/drawer.css`.
 */
export function Drawer(props: DrawerProps): JSX.Element {
  let closeBtn!: HTMLButtonElement;
  const opener = document.activeElement as HTMLElement | null;
  const token = pushModal();
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && isTopModal(token)) props.onClose();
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
    <div class="drawer-scrim" onClick={() => props.onClose()}>
      <aside
        class="drawer"
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        onClick={(e) => e.stopPropagation()}
      >
        <header class="drawer__head">
          <h3>{props.title}</h3>
          <button
            ref={closeBtn}
            class={props.closeIcon ? 'close-x' : 'btn-secondary'}
            aria-label={props.closeIcon ? 'Close' : undefined}
            title={props.closeIcon ? 'Close' : undefined}
            onClick={() => props.onClose()}
          >
            {props.closeIcon ? '×' : 'Close'}
          </button>
        </header>
        <div class="drawer__body">{props.children}</div>
      </aside>
    </div>
  );
}
