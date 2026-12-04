import { Show, type JSX } from 'solid-js';
import { ParameterSlider } from './ParameterSlider.tsx';
import {
  numSubsets,
  setNumSubsets,
  subsetsPerSession,
  setSubsetsPerSession,
  targetCoverage,
  setTargetCoverage,
  aspectRatio,
  setAspectRatio,
  seed,
  setSeed,
  coverageStats,
  maxNonOverlappingK,
  subsetPlan,
} from '../../lib/subset-store.ts';
import { isRunLocked } from '../../lib/iteration-store.ts';
import { samplingRate } from '../../lib/data-store.ts';
import { isJoint } from '../../lib/session-store.ts';

/**
 * The subset settings. With one session: the number of subsets. With several (a Joint load):
 * subsets per session (each session gets a count in proportion to its length), and the stats
 * name the subset window in seconds and the total placed.
 */
export function SubsetConfig(): JSX.Element {
  const perSessionK = () => (isJoint() ? subsetsPerSession() : numSubsets());
  const windowSeconds = () => {
    const fs = samplingRate();
    return fs ? subsetPlan().tSub / fs : null;
  };
  return (
    <div class="param-panel">
      <div class="param-panel__sliders">
        <Show
          when={isJoint()}
          fallback={
            <ParameterSlider
              label="Subsets (K)"
              value={numSubsets}
              setValue={(v) => setNumSubsets(Math.round(v))}
              min={1}
              max={20}
              step={1}
              format={(v) => String(Math.round(v))}
              disabled={isRunLocked()}
            />
          }
        >
          <ParameterSlider
            label="Subsets per session"
            value={subsetsPerSession}
            setValue={(v) => setSubsetsPerSession(Math.round(v))}
            min={1}
            max={20}
            step={1}
            format={(v) => String(Math.round(v))}
            disabled={isRunLocked()}
            help="Each session gets this many subsets in proportion to its length (at least 3). No subset crosses a session boundary, and all have one size."
          />
        </Show>

        <ParameterSlider
          label="Total Coverage"
          value={() => targetCoverage() * 100}
          setValue={(v) => setTargetCoverage(Math.round(v) / 100)}
          min={10}
          max={100}
          step={5}
          format={(v) => String(Math.round(v))}
          unit="%"
          disabled={isRunLocked()}
        />

        <ParameterSlider
          label="Subset Aspect Ratio"
          value={aspectRatio}
          setValue={setAspectRatio}
          min={0}
          max={1}
          step={0.001}
          toSlider={(v) => Math.log2(v) / 6 + 0.5}
          fromSlider={(p) => Math.pow(2, (p - 0.5) * 6)}
          format={(v) => v.toFixed(1)}
          disabled={isRunLocked()}
        />

        <ParameterSlider
          label="Seed"
          value={seed}
          setValue={(v) => setSeed(Math.round(v))}
          min={0}
          max={2 ** 31 - 1}
          step={1}
          format={(v) => String(Math.round(v))}
          disabled={isRunLocked()}
          noSlider
        />
      </div>

      <p class="subset-stats-inline">
        {coverageStats().cellPct.toFixed(0)}% cells, {coverageStats().timePct.toFixed(0)}% time,{' '}
        {coverageStats().totalPct.toFixed(0)}% total
        <Show when={isJoint()}>
          {' '}
          &middot; {subsetPlan().rects.length} subsets of{' '}
          {windowSeconds() !== null
            ? `${windowSeconds()!.toFixed(0)} s`
            : `${subsetPlan().tSub} frames`}{' '}
          x {subsetPlan().nSub} cells
        </Show>
      </p>

      <Show when={perSessionK() > maxNonOverlappingK()}>
        <span class="stat-item__warn">
          K &gt; {maxNonOverlappingK()}
          {isJoint() ? ' per session' : ''} causes overlap
        </span>
      </Show>
    </div>
  );
}
