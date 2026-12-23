import { createSignal, onCleanup, Show, createEffect, type JSX } from 'solid-js';

export interface HelpTipProps {
  /** Accessible name of the "?" button (what it explains, e.g. "About the worker squares"). */
  label: string;
  /** The explanation. */
  children: JSX.Element;
  /** Controlled open state (default: the tip keeps its own). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Extra class of the popover (placement is the caller's: see below). */
  popClass?: string;
  /** `info`: a small italic "i" that also opens on hover and keyboard focus and pins on click. */
  variant?: 'mark' | 'info';
  /** Tooltip of the button. */
  title?: string;
  testid?: string;
}

/**
 * A "?" button that opens an explanation. The popover is absolutely positioned against the
 * nearest positioned ancestor, so the caller decides where it sits (`popClass`). Escape and a
 * press outside close it.
 */
export function HelpTip(p: HelpTipProps): JSX.Element {
  const [own, setOwn] = createSignal(false);
  const [peek, setPeek] = createSignal(false);
  const info = () => p.variant === 'info';
  const open = () => p.open ?? (own() || (info() && peek()));
  const set = (v: boolean) => {
    setOwn(v);
    if (!v) setPeek(false);
    p.onOpenChange?.(v);
  };
  const peekOn = () => info() && setPeek(true);
  const peekOff = () => info() && setPeek(false);
  let btn: HTMLButtonElement | undefined;
  let pop: HTMLDivElement | undefined;
  const outside = (e: PointerEvent) => {
    const t = e.target as Node | null;
    if (t && (btn?.contains(t) || pop?.contains(t))) return;
    set(false);
  };
  createEffect(() => {
    if (typeof document === 'undefined') return;
    if (open()) document.addEventListener('pointerdown', outside);
    else document.removeEventListener('pointerdown', outside);
  });
  onCleanup(() => {
    if (typeof document !== 'undefined') document.removeEventListener('pointerdown', outside);
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open()) {
      set(false);
      e.stopPropagation();
      btn?.focus();
    }
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        class={info() ? 'help-tip help-tip--info' : 'help-tip'}
        aria-label={p.label}
        aria-expanded={open()}
        title={p.title ?? p.label}
        data-testid={p.testid}
        onClick={() => set(!own())}
        onKeyDown={onKey}
        onPointerEnter={peekOn}
        onPointerLeave={peekOff}
        onFocus={peekOn}
        onBlur={peekOff}
      >
        {info() ? 'i' : '?'}
      </button>
      <Show when={open()}>
        <div
          ref={pop}
          class={`help-tip__pop${p.popClass ? ' ' + p.popClass : ''}`}
          role="dialog"
          aria-label={p.label}
          onKeyDown={onKey}
          onPointerEnter={peekOn}
          onPointerLeave={peekOff}
        >
          {p.children}
        </div>
      </Show>
    </>
  );
}
