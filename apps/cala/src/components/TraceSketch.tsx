import { For, type JSX } from 'solid-js';

// Illustrative footprints and traces. The same three contours identify their traces.
const cells = [
  {
    x: 54,
    y: 39,
    color: 'var(--stage-discover)',
    trace:
      'l12 1 6 -2 6 1 3 -18 3 6 4 7 7 4 8 1 8 -1 5 1 3 -10 4 6 5 3 10 1 6 -1 5 1 5 -21 4 10 6 7 7 3 14 -1 5 1 4 -5 5 4 11 1',
  },
  {
    x: 105,
    y: 74,
    color: 'var(--stage-settle)',
    trace:
      'l8 -1 5 1 9 -2 4 2 5 -1 5 -8 4 6 6 2 7 -1 3 -20 3 8 4 7 5 3 6 2 9 -1 5 1 3 -6 3 4 5 2 14 -1 7 1 4 -14 4 9 6 4 9 1 10 -1',
  },
  {
    x: 43,
    y: 105,
    color: 'var(--stage-extract)',
    trace:
      'l7 1 5 -1 4 -10 5 6 6 4 10 -1 7 1 9 -1 5 1 6 -1 5 1 7 -17 4 10 3 -14 3 7 5 8 8 5 8 1 5 -1 7 1 5 -5 5 4 10 1 14 -1 8 1',
  },
];

/** The start page's illustration: three footprints, each linked to its trace. */
export function TraceSketch(): JSX.Element {
  return (
    <svg class="cala-traces" viewBox="0 0 358 146" fill="none" aria-hidden="true">
      <defs>
        <pattern id="cala-dots" width="8" height="8" patternUnits="userSpaceOnUse">
          <circle cx="4" cy="4" r=".8" fill="var(--mark-neutral)" opacity=".42" />
        </pattern>
      </defs>
      <rect width="358" height="146" fill="url(#cala-dots)" />
      <g stroke="var(--mark-neutral)" opacity=".6">
        <path d="M8 23V8h15m103 0h15v15m0 100v15h-15m-103 0H8v-15" />
        <For
          each={[
            [27, 64],
            [89, 23],
            [69, 82],
            [113, 116],
            [126, 37],
            [79, 126],
            [21, 20],
            [32, 127],
            [62, 58],
          ]}
        >
          {([x, y], i) => (
            <ellipse
              cx={x}
              cy={y}
              rx={6 + (i() % 5)}
              ry={4 + (i() % 4)}
              transform={`rotate(${i() * 43} ${x} ${y})`}
            />
          )}
        </For>
      </g>
      <For each={cells}>
        {(c, i) => (
          <g class="cala-signal" stroke={c.color} stroke-width="1.7" stroke-linejoin="round">
            <rect
              x="166"
              y={i() * 42 + 5}
              width="188"
              height="40"
              fill="transparent"
              stroke="none"
            />
            <path
              d={`M${c.x + 14} ${c.y} L153 ${34 + i() * 42} h15`}
              stroke-dasharray="2 4"
              opacity=".6"
            />
            <g
              class="cala-signal__cell"
              transform={`translate(${c.x} ${c.y}) rotate(${i() * 61})`}
              fill={c.color}
              fill-opacity=".14"
            >
              <path d="M-15 2Q-17-9-6-12T11-8Q18 1 10 10T-7 11Z" />
              <path d="M-8 1Q-8-7 1-6T7 4Q1 12-8 1Z" stroke-width="1" />
            </g>
            <path
              class="cala-signal__trace"
              pathLength="1"
              d={`M174 ${34 + i() * 42} ${c.trace}`}
            />
          </g>
        )}
      </For>
    </svg>
  );
}
