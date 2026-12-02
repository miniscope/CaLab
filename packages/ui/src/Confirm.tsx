import { Show, createSignal, onCleanup, untrack, type JSX } from 'solid-js';
import { Dialog } from './Dialog.tsx';

/** What a confirmation asks. */
export interface ConfirmRequest {
  title: string;
  /** What will happen, in a sentence or two. */
  message: JSX.Element;
  /** The label of the button that goes ahead (default "Confirm"). */
  confirmLabel?: string;
  /** The label of the button that changes nothing (default "Cancel"). */
  cancelLabel?: string;
}

interface Pending extends ConfirmRequest {
  resolve: (ok: boolean) => void;
}

const [pending, setPending] = createSignal<Pending | null>(null);
/** Mounted hosts. */
let hosted = 0;

/**
 * Ask the user to confirm through the page's {@link ConfirmHost}. Resolves true when they go
 * ahead; false on Cancel, Close, Escape or the scrim, when another request replaces this one,
 * and at once when no host is mounted.
 */
export function confirmAction(req: ConfirmRequest): Promise<boolean> {
  if (!hosted) return Promise.resolve(false);
  untrack(pending)?.resolve(false);
  let resolve!: (ok: boolean) => void;
  const answer = new Promise<boolean>((r) => (resolve = r));
  setPending({ ...req, resolve });
  return answer;
}

/** Where confirmations open: a modal `Dialog` on top of any other. Mount one per page. */
export function ConfirmHost(): JSX.Element {
  hosted++;
  const settle = (ok: boolean) => {
    const p = pending();
    setPending(null);
    p?.resolve(ok);
  };
  // Unmounting the host answers an open question with "no".
  onCleanup(() => {
    hosted--;
    settle(false);
  });
  return (
    <Show when={pending()} keyed>
      {(p) => (
        <Dialog
          title={p.title}
          testid="confirm"
          onClose={() => settle(false)}
          footer={
            <>
              <button
                type="button"
                class="btn-secondary"
                data-testid="confirm-cancel"
                onClick={() => settle(false)}
              >
                {p.cancelLabel ?? 'Cancel'}
              </button>
              <button
                type="button"
                class="btn-primary"
                data-testid="confirm-ok"
                onClick={() => settle(true)}
              >
                {p.confirmLabel ?? 'Confirm'}
              </button>
            </>
          }
        >
          <div class="confirm__message">{p.message}</div>
        </Dialog>
      )}
    </Show>
  );
}
