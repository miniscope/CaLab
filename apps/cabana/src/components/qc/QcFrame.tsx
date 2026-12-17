import type { Component, JSX } from 'solid-js';
import { For, Show, createSignal } from 'solid-js';
import { Badge, Dialog, HelpTip, Menu } from '@calab/ui';
import { SettingsFields } from '../SettingsFields.tsx';
import { endReview, reviewState, type QcGroup } from '../../lib/qc-review.ts';

/** A check's computed result. `block` stops the item it judges (a frame label) from being used. */
export type CheckResult = 'pass' | 'warn' | 'fail' | 'block' | null;

export interface CheckRow {
  id: string;
  label: string;
  result: CheckResult;
  /** The measured value and its limit, e.g. "2.1% · allow 5%". */
  value: string;
  /** A heading the row sits under (an annotation file's name, "Frame labels"). */
  group?: string;
}

const ICON: Record<Exclude<CheckResult, null>, string> = {
  pass: '✓',
  warn: '!',
  fail: '✕',
  block: '✕',
};
const WORD: Record<Exclude<CheckResult, null>, string> = {
  pass: 'passed',
  warn: 'warning',
  fail: 'failed',
  block: 'blocked',
};

/** "1 failed · 2 warnings", or "all passed". */
export function resultSummary(rows: readonly CheckRow[]): { text: string; worst: CheckResult } {
  const n = (r: CheckResult) => rows.filter((x) => x.result === r).length;
  const parts = (['block', 'fail', 'warn'] as const)
    .filter((r) => n(r) > 0)
    .map((r) => `${n(r)} ${r === 'warn' ? (n(r) === 1 ? 'warning' : 'warnings') : WORD[r]}`);
  const worst = (['block', 'fail', 'warn'] as const).find((r) => n(r) > 0) ?? 'pass';
  return { text: parts.length ? parts.join(' · ') : 'all passed', worst };
}

const chipTone = (r: CheckResult) => (r === 'pass' ? 'ok' : r === 'warn' ? 'warning' : 'critical');

/** The checks of a pop-up as its local navigation: icon, name, value and limit. */
const CheckList: Component<{
  rows: readonly CheckRow[];
  selected: string;
  onSelect: (id: string) => void;
}> = (p) => (
  <div class="qc-checks" role="listbox" aria-label="Checks" data-testid="qc-checks">
    <For each={p.rows}>
      {(row, i) => (
        <>
          <Show when={row.group && row.group !== p.rows[i() - 1]?.group}>
            <div class="qc-checks__group">{row.group}</div>
          </Show>
          <button
            type="button"
            role="option"
            aria-selected={row.id === p.selected}
            class="qc-checks__row"
            classList={{ 'qc-checks__row--on': row.id === p.selected }}
            data-testid={`qc-check-${row.id}`}
            data-result={row.result ?? 'not_measured'}
            onClick={() => p.onSelect(row.id)}
          >
            <span class={`qc-icon qc-icon--${row.result ?? 'none'}`} aria-hidden="true">
              {row.result ? ICON[row.result] : '–'}
            </span>
            <span>
              <span class="qc-checks__name">{row.label}</span>
              <span class="qc-sr"> {row.result ? WORD[row.result] : 'not measured'}</span>
              <span class="qc-checks__value">{row.value}</span>
            </span>
          </button>
        </>
      )}
    </For>
    <p class="qc-checks__note">
      Passed, warning and failed are computed. Whether you have reviewed them is set in the footer.
    </p>
  </div>
);

/** A plot with its title, "How to read this plot" and an Expand toggle that makes it taller. */
export const PlotCard: Component<{
  title: string;
  help: JSX.Element;
  testid?: string;
  children: JSX.Element;
}> = (p) => {
  const [big, setBig] = createSignal(false);
  return (
    <section class="qc-plot" classList={{ 'qc-plot--big': big() }} data-testid={p.testid}>
      <header class="qc-plot__head">
        <h3 class="qc-plot__title">{p.title}</h3>
        <HelpTip label="How to read this plot" title="How to read this plot">
          {p.help}
        </HelpTip>
        <button
          type="button"
          class="btn-secondary btn-small"
          aria-pressed={big()}
          onClick={() => setBig(!big())}
        >
          {big() ? 'Shrink' : 'Expand'}
        </button>
      </header>
      <div class="qc-plot__body">{p.children}</div>
    </section>
  );
};

/**
 * The frame the QC pop-ups share: checks on the left, the selected check's plots in the middle,
 * its controls on the right, and the review actions in the footer. Choices in a pop-up are drafts
 * until Apply; closing with drafts asks first.
 */
export const QcFrame: Component<{
  title: string;
  group: QcGroup;
  testid: string;
  help: string;
  rows: readonly CheckRow[];
  selected: string;
  onSelect: (id: string) => void;
  /** Choices made here and not applied yet. */
  drafts?: number;
  /** Apply the drafts; absent when the pop-up has nothing to apply. */
  onApply?: () => void;
  /** What the footer says beside the buttons (a blocked label, nothing to correct). */
  status?: JSX.Element;
  aside: JSX.Element;
  onClose: () => void;
  children: JSX.Element;
}> = (p) => {
  const [limits, setLimits] = createSignal(false);
  const [confirm, setConfirm] = createSignal(false);
  const summary = () => resultSummary(p.rows);
  const drafts = () => p.drafts ?? 0;
  const close = () => (drafts() > 0 ? setConfirm(true) : p.onClose());
  const finish = (continued: boolean) => {
    if (!continued) p.onApply?.();
    endReview(p.group, continued);
    p.onClose();
  };
  const state = () => reviewState(p.group);
  return (
    <Dialog
      closeIcon
      title={p.title}
      tone="qc"
      size="wide"
      testid={p.testid}
      chips={
        <>
          <Badge tone={chipTone(summary().worst)} testid={`${p.testid}-result`}>
            {summary().text}
          </Badge>
          <HelpTip label={`About ${p.title}`}>{p.help}</HelpTip>
        </>
      }
      actions={
        <Menu
          label="Actions"
          alignEnd
          testid={`${p.testid}-actions`}
          items={[
            {
              label: limits() ? 'Hide QC limits' : 'QC limits',
              onSelect: () => setLimits(!limits()),
              testid: `${p.testid}-limits`,
            },
          ]}
        />
      }
      nav={<CheckList rows={p.rows} selected={p.selected} onSelect={p.onSelect} />}
      aside={limits() ? <SettingsFields prefixes={['/qc']} testid="qc-limits" /> : p.aside}
      footer={
        <Show
          when={!confirm()}
          fallback={
            <div class="qc-footer" role="alertdialog" aria-label="Close without applying?">
              <span class="qc-footer__status">
                {drafts()} {drafts() === 1 ? 'choice is' : 'choices are'} not applied. Closing
                discards {drafts() === 1 ? 'it' : 'them'} and leaves this section not reviewed.
              </span>
              <button type="button" class="btn-secondary" onClick={() => setConfirm(false)}>
                Keep editing
              </button>
              <button
                type="button"
                class="btn-secondary"
                data-testid={`${p.testid}-discard`}
                onClick={() => p.onClose()}
              >
                Discard and close
              </button>
            </div>
          }
        >
          <div class="qc-footer">
            <span class="qc-footer__status" data-testid={`${p.testid}-status`}>
              <Show when={drafts() > 0} fallback={p.status ?? reviewWord(state())}>
                {drafts()} {drafts() === 1 ? 'choice' : 'choices'} not applied yet
              </Show>
            </span>
            <Show when={summary().worst !== 'pass'}>
              <button
                type="button"
                class="btn-secondary"
                data-testid={`${p.testid}-continue`}
                onClick={() => finish(true)}
              >
                Continue without fixing
              </button>
            </Show>
            <button
              type="button"
              class="btn-primary"
              data-testid={`${p.testid}-reviewed`}
              onClick={() => finish(false)}
            >
              {p.onApply ? 'Apply and mark reviewed' : 'Mark reviewed'}
            </button>
          </div>
        </Show>
      }
      onClose={close}
    >
      {p.children}
    </Dialog>
  );
};

const reviewWord = (s: ReturnType<typeof reviewState>) =>
  s === 'reviewed'
    ? 'Reviewed'
    : s === 'continued'
      ? 'Continued with problems left'
      : 'Not reviewed yet';
