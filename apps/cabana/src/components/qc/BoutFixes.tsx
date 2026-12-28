import type { Component } from 'solid-js';
import { For, Show, createSignal } from 'solid-js';
import { prepared } from '../../lib/project-store.ts';
import { params, setParams } from '../../lib/settings-store.ts';
import { PreviewTick } from './PreviewTick.tsx';

/** One fix: whether it is on, and its value in s (kept while off). */
interface Fix {
  on: boolean;
  value: number;
}

const FIXES = [
  {
    key: 'merge_gap_s',
    label: 'Merge bouts closer than',
    help: 'Bouts of one label that overlap or are closer than this become one bout.',
    fallback: 0.5,
    max: 2,
  },
  {
    key: 'min_bout_s',
    label: 'Remove bouts shorter than',
    help: 'Bouts shorter than this are removed, after merging.',
    fallback: 0.25,
    max: 1,
  },
] as const;

type Key = (typeof FIXES)[number]['key'];

/**
 * The bout fixes as drafts over `preprocess.bouts`: a value of 0 there is off. A fix turned on
 * starts at CaBaNA's default (0.5 s, 0.25 s). Apply writes both settings; the files never change.
 */
export function createBoutDrafts() {
  const saved = (k: Key): Fix => {
    const v = params().preprocess.bouts[k];
    return { on: v > 0, value: v > 0 ? v : FIXES.find((f) => f.key === k)!.fallback };
  };
  const [drafts, setDrafts] = createSignal<Partial<Record<Key, Fix>>>({});
  /** Previewing the original data: both fixes off. Nothing is saved until Apply. */
  const [restoring, setRestoring] = createSignal(false);
  const fix = (k: Key): Fix =>
    restoring() ? { ...saved(k), on: false } : (drafts()[k] ?? saved(k));
  const value = (f: Fix) => (f.on ? f.value : 0);
  const changed = () =>
    FIXES.filter((f) => value(fix(f.key)) !== params().preprocess.bouts[f.key]).length;
  return {
    fix,
    restoring,
    setRestoring,
    /** Whether any fix is applied now, so there is something to restore. */
    canRestore: () => FIXES.some((f) => params().preprocess.bouts[f.key] > 0),
    set: (k: Key, f: Fix) => {
      // Editing a fix leaves the preview and goes back to the draft with this edit.
      setRestoring(false);
      setDrafts({ ...drafts(), [k]: f });
    },
    changed,
    apply: () => {
      setParams(
        Object.fromEntries(FIXES.map((f) => [`/preprocess/bouts/${f.key}`, value(fix(f.key))])),
      );
      setDrafts({});
      setRestoring(false);
    },
  };
}

/** The tick box and slider of each fix, and what the applied settings did. */
export const BoutFixes: Component<{ drafts: ReturnType<typeof createBoutDrafts> }> = (p) => {
  const done = () => prepared()?.boutCleanup;
  return (
    <div class="qc-item" data-testid="qc-bout-fixes">
      <h3 class="qc-plot__title">Fix all bouts</h3>
      <For each={FIXES}>
        {(f) => {
          const cur = () => p.drafts.fix(f.key);
          return (
            <div class="qc-fix">
              <label class="qc-fix__head" title={f.help}>
                <input
                  type="checkbox"
                  checked={cur().on}
                  data-testid={`qc-fix-${f.key}`}
                  onChange={(e) => p.drafts.set(f.key, { ...cur(), on: e.currentTarget.checked })}
                />
                {f.label} <strong>{cur().value.toFixed(2)} s</strong>
              </label>
              <input
                type="range"
                min="0.05"
                max={f.max}
                step="0.05"
                value={cur().value}
                disabled={!cur().on}
                aria-label={`${f.label} (s)`}
                data-testid={`qc-fix-${f.key}-value`}
                onInput={(e) =>
                  p.drafts.set(f.key, { on: true, value: Number(e.currentTarget.value) })
                }
              />
            </div>
          );
        }}
      </For>
      <p class="qc-item__note">
        Applies to every annotation file, for every analysis; the files are never changed. The
        checks keep showing the bouts as annotated.
      </p>
      <Show when={done() && (done()!.merged > 0 || done()!.removed > 0)}>
        <p class="qc-item__note" data-testid="qc-bout-cleanup">
          Now in use: {done()!.merged} merged into an earlier bout, {done()!.removed} removed.
        </p>
      </Show>
      <PreviewTick
        label="Restore original data"
        previews="the bouts as annotated, with both fixes off"
        checked={p.drafts.restoring()}
        onChange={p.drafts.setRestoring}
        disabled={p.drafts.canRestore() ? null : 'No fixes applied yet.'}
        testid="qc-restore-bouts"
      />
    </div>
  );
};
