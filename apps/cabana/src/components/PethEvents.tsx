import type { Component } from 'solid-js';
import { For, Show, createMemo, createResource } from 'solid-js';
import { errMsg } from '@calab/core';
import { StatusNote } from '@calab/ui';
import type { CabanaParams } from '../params/cabana-params.d.ts';
import type { PethEventCount } from '../workers/cabana-types.ts';
import {
  chooseEventValue,
  countEvents,
  durationS,
  eventBouts,
  eventRows,
  eventSource,
  eventValue,
  sessionFrameTimes,
  type EventRow,
} from '../lib/peth-store.ts';
import { HowToRead } from './HowToRead.tsx';

/** Dropped events of one count: outside the recording, past an edge, overlapping. */
const dropped = (c: PethEventCount) => c.outside + c.edge + c.overlap;

const rowName = (r: EventRow) => r.value ?? 'all';

/**
 * The events of every value of the chosen set, counted as a run with that choice would take them
 * with the settings `params` (the Configure draft), and the session timeline of the events. A
 * click on a row chooses its value. The counts come from the engine (`pethEvents`); nothing is
 * computed here.
 */
export const PethEvents: Component<{ params: () => CabanaParams }> = (p) => {
  const [counts] = createResource(
    () => {
      const rows = eventRows();
      const t = sessionFrameTimes();
      return rows.length > 0 && t ? { rows, prm: p.params() } : null;
    },
    ({ rows, prm }) => countEvents(rows, prm),
  );
  const chosen = () => eventRows().findIndex((r) => r.value === eventValue());
  /** The counts, or undefined while counting or after a refusal (reading a failed resource throws). */
  const ok = (): PethEventCount[] | undefined => (counts.error ? undefined : counts.latest);
  const countOf = (i: number): PethEventCount | undefined => ok()?.[i];
  return (
    <div class="peth-events-plan" data-testid="peth-events-plan">
      <Show when={counts.error}>
        <StatusNote tone="critical">Time markers not counted: {errMsg(counts.error)}</StatusNote>
      </Show>
      <table class="place-inspector__table peth-events-table" data-testid="peth-events-table">
        <thead>
          <tr>
            <th />
            <th>{eventSource().startsWith('label') ? 'Label value' : 'Label'}</th>
            <th>Time markers</th>
            <th>Analyzed</th>
            <th>Dropped</th>
            <th>Too short</th>
            <th>Too close</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          <For each={eventRows()}>
            {(r, i) => {
              const c = () => countOf(i());
              return (
                <tr
                  classList={{ 'is-selected': chosen() === i() }}
                  data-testid="peth-events-row"
                  onClick={() => chooseEventValue(r.value)}
                >
                  <td>
                    <input
                      type="radio"
                      name="peth-events-choice"
                      aria-label={`Align to ${rowName(r)}`}
                      checked={chosen() === i()}
                      onChange={() => chooseEventValue(r.value)}
                    />
                  </td>
                  <th>{rowName(r)}</th>
                  <Show
                    when={c()}
                    fallback={
                      <td colSpan={6} class="peth-events-table__wait">
                        {counts.error ? '' : 'counting'}
                      </td>
                    }
                  >
                    {(x) => (
                      <>
                        <td>{x().given + x().short + x().close}</td>
                        <td>{x().kept.length}</td>
                        <td
                          title={`outside ${x().outside} · edge ${x().edge} · overlap ${x().overlap}`}
                        >
                          {dropped(x())}
                        </td>
                        <td>{x().short}</td>
                        <td>{x().close}</td>
                        <td>
                          <span
                            class="run-status"
                            classList={{
                              'run-status--current': x().enoughEvents,
                              'run-status--rerun': !x().enoughEvents,
                            }}
                          >
                            {x().enoughEvents ? 'Ready' : 'Too few'}
                          </span>
                        </td>
                      </>
                    )}
                  </Show>
                </tr>
              );
            }}
          </For>
        </tbody>
      </table>
      <Show when={chosen() >= 0 && countOf(chosen())}>
        {(c) => <EventSummary name={rowName(eventRows()[chosen()])} c={c()} prm={p.params()} />}
      </Show>
      <Show when={ok() && sessionFrameTimes()}>
        <EventTimeline counts={ok() ?? []} t={sessionFrameTimes()!} chosen={chosen()} />
      </Show>
    </div>
  );
};

/** The counts of the chosen row in words, with the reason for each drop. */
const EventSummary: Component<{ name: string; c: PethEventCount; prm: CabanaParams }> = (p) => {
  const reasons = () =>
    [
      [p.c.short, `Too short to give a time marker (under ${p.prm.peth.min_epoch_s} s)`],
      [p.c.close, `Started less than ${p.prm.peth.min_gap_s} s after the previous epoch ended`],
      [p.c.outside, 'Outside the recording'],
      [
        p.c.edge,
        `Window (${p.prm.peth.pre_s} s before, ${p.prm.peth.post_s} s after) runs past the recording's edge`,
      ],
      [p.c.overlap, 'Window overlaps the previous analyzed time marker'],
    ].filter(([n]) => (n as number) > 0) as [number, string][];
  return (
    <div class="peth-event-summary" data-testid="peth-event-summary">
      <p>
        <strong>{p.name}</strong>: {p.c.given + p.c.short + p.c.close} time markers,{' '}
        {p.c.kept.length} analyzed, {dropped(p.c) + p.c.short + p.c.close} left out.
      </p>
      <Show when={reasons().length > 0}>
        <ul>
          <For each={reasons()}>
            {([n, why]) => (
              <li>
                {why}: {n}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={!p.c.enoughEvents}>
        <StatusNote tone="warning">
          Fewer than {Math.max(2, p.prm.peth.min_events)} time markers are analyzed: the run gives
          no p-values.
        </StatusNote>
      </Show>
    </div>
  );
};

const TW = 640;
const LANE = 18;
const LEFT = 96;

/** One lane per row over the whole session: bouts as bars, analyzed events filled, dropped hollow. */
const EventTimeline: Component<{
  counts: PethEventCount[];
  t: Float64Array;
  chosen: number;
}> = (p) => {
  const end = () => Math.max(durationS(), p.t[p.t.length - 1] ?? 0) || 1;
  const x = (s: number) => LEFT + (Math.min(Math.max(s, 0), end()) / end()) * (TW - LEFT - 8);
  const rows = createMemo(() => eventRows().slice(0, p.counts.length));
  const h = () => rows().length * LANE + 22;
  const marks = (c: PethEventCount) => {
    const kept = new Map<number, number>();
    for (const f of c.kept) kept.set(f, (kept.get(f) ?? 0) + 1);
    return Array.from(c.aligned, (f) => {
      const k = kept.get(f) ?? 0;
      if (k > 0) kept.set(f, k - 1);
      return { s: p.t[f], kept: k > 0 };
    });
  };
  const bouts = (r: EventRow) =>
    eventBouts().filter((b) => r.value === null || b.label === r.value);
  return (
    <figure class="peth-events-timeline">
      <figcaption>Session timeline</figcaption>
      <svg
        viewBox={`0 0 ${TW} ${h()}`}
        role="img"
        aria-label="Time markers of each label over the session: analyzed markers filled, dropped markers hollow"
        data-testid="peth-events-timeline"
      >
        <For each={rows()}>
          {(r, i) => {
            const y = () => i() * LANE + LANE / 2;
            return (
              <g classList={{ 'is-selected': p.chosen === i() }}>
                <text x={LEFT - 6} y={y() + 4} text-anchor="end" class="axis-label">
                  {rowName(r)}
                </text>
                <line x1={LEFT} x2={TW - 8} y1={y()} y2={y()} stroke="var(--border-subtle)" />
                <For each={bouts(r)}>
                  {(b) => (
                    <rect
                      x={x(b.start_s)}
                      width={Math.max(1, x(b.stop_s) - x(b.start_s))}
                      y={y() - 4}
                      height={8}
                      fill="color-mix(in srgb, var(--accent) 22%, transparent)"
                    />
                  )}
                </For>
                <For each={marks(p.counts[i()])}>
                  {(m) => (
                    <circle
                      cx={x(m.s)}
                      cy={y()}
                      r={3}
                      fill={m.kept ? 'var(--accent)' : 'var(--surface)'}
                      stroke={m.kept ? 'var(--accent)' : 'var(--status-critical)'}
                      data-kept={m.kept ? '1' : '0'}
                    />
                  )}
                </For>
              </g>
            );
          }}
        </For>
        <text x={LEFT} y={h() - 4} class="axis-label">
          0 s
        </text>
        <text x={TW - 8} y={h() - 4} text-anchor="end" class="axis-label">
          {end().toFixed(0)} s
        </text>
      </svg>
      <HowToRead>
        One lane per label, over the whole session ({end().toFixed(0)} s, a fixed axis). Filled dots
        are the time markers a run analyzes; hollow dots are time markers dropped because their
        window runs past the recording's edge or overlaps the previous analyzed time marker. Bars
        are the bouts of an epoch set: a bout with no dot is too short, or starts too soon after the
        previous bout, to give a time marker. Counts follow the settings in this window, saved or
        not.
      </HowToRead>
    </figure>
  );
};
