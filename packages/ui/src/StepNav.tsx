import { Index, Show, type JSX } from 'solid-js';

/** One row of a `StepNav`. */
export interface StepNavItem {
  id: string;
  label: string;
  /** A short status line under the label ("Complete", "2 of 4 reviewed"). */
  status?: string;
  /** Why the step cannot be opened now; the row is shown greyed. */
  disabled?: string | null;
  /** Show the row's number (`1 Data setup`). Default true. */
  numbered?: boolean;
  testid?: string;
}

export interface StepNavProps {
  /** Accessible name of the list ("Steps"). */
  label: string;
  items: readonly StepNavItem[];
  active: string | null;
  onSelect: (id: string) => void;
  class?: string;
}

/**
 * A vertical list of an app's steps, each with a status line: the left-hand navigation of a
 * guided flow. The active row is filled; a disabled row keeps its place and says why. Numbering
 * counts only the numbered rows, so a heading row (a project) can sit above the steps. Rows are
 * matched by position, so a status change updates a row in place and never replaces its button
 * (a click in flight on a replaced button is lost).
 */
export function StepNav(p: StepNavProps): JSX.Element {
  const numberOf = (id: string): number | null => {
    let n = 0;
    for (const it of p.items) {
      if (it.numbered === false) continue;
      n++;
      if (it.id === id) return n;
    }
    return null;
  };
  return (
    <nav class={`step-nav${p.class ? ' ' + p.class : ''}`} aria-label={p.label}>
      <Index each={p.items}>
        {(item) => (
          <button
            type="button"
            class="step-nav__item"
            classList={{
              'step-nav__item--active': p.active === item().id,
              'step-nav__item--heading': item().numbered === false,
            }}
            aria-current={p.active === item().id ? 'step' : undefined}
            disabled={!!item().disabled}
            title={item().disabled ?? undefined}
            data-testid={item().testid}
            onClick={() => p.onSelect(item().id)}
          >
            <span class="step-nav__label">
              <Show when={numberOf(item().id)}>
                {(n) => <span class="step-nav__num">{n()}</span>}
              </Show>
              {item().label}
            </span>
            <Show when={item().disabled ?? item().status}>
              {(s) => <span class="step-nav__status">{s()}</span>}
            </Show>
          </button>
        )}
      </Index>
    </nav>
  );
}
