import { describe, it, expect, afterEach, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ToastHost, dismissToast, showToast, toasts } from '../Toast.tsx';
import { ConfirmHost, confirmAction } from '../Confirm.tsx';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

function mount(fn: () => import('solid-js').JSX.Element): void {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(fn, host);
}

const q = (id: string) => document.querySelectorAll(`[data-testid="${id}"]`);

describe('Toast', () => {
  it('shows a message in a live region and removes it after its time', () => {
    vi.useFakeTimers();
    mount(() => <ToastHost />);
    showToast('Saved', { durationMs: 1000 });
    expect(q('toast-host')[0].getAttribute('aria-live')).toBe('polite');
    expect(q('toast')[0].textContent).toContain('Saved');
    vi.advanceTimersByTime(999);
    expect(q('toast')).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(q('toast')).toHaveLength(0);
  });

  it('dismisses on its button, keeps the others, and clears all when the host goes', () => {
    mount(() => <ToastHost />);
    const a = showToast('one');
    showToast('two', { tone: 'warning' });
    expect(q('toast')[1].className).toContain('toast--warning');
    (q('toast')[0].querySelector('button') as HTMLButtonElement).click();
    expect(toasts().map((t) => t.text)).toEqual(['two']);
    dismissToast(a);
    dispose?.();
    dispose = undefined;
    expect(toasts()).toEqual([]);
  });
});

describe('Confirm', () => {
  it('resolves true on the confirm button and false on Cancel or Escape', async () => {
    mount(() => <ConfirmHost />);
    const yes = confirmAction({
      title: 'Apply?',
      message: 'It changes settings.',
      confirmLabel: 'Apply',
    });
    expect(q('confirm')).toHaveLength(1);
    expect((q('confirm-ok')[0] as HTMLButtonElement).textContent).toBe('Apply');
    (q('confirm-ok')[0] as HTMLButtonElement).click();
    expect(await yes).toBe(true);
    expect(q('confirm')).toHaveLength(0);

    const no = confirmAction({ title: 'Apply?', message: 'x' });
    (q('confirm-cancel')[0] as HTMLButtonElement).click();
    expect(await no).toBe(false);

    const esc = confirmAction({ title: 'Apply?', message: 'x' });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await esc).toBe(false);
  });

  it('answers no without a host, when replaced, and when the host goes', async () => {
    expect(await confirmAction({ title: 't', message: 'm' })).toBe(false);
    mount(() => <ConfirmHost />);
    const first = confirmAction({ title: 'first', message: 'm' });
    const second = confirmAction({ title: 'second', message: 'm' });
    expect(await first).toBe(false);
    dispose?.();
    dispose = undefined;
    expect(await second).toBe(false);
  });
});
