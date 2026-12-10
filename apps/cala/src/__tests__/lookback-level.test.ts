import { describe, expect, it } from 'vitest';
import {
  LOOKBACK_LEVELS,
  lookbackLevel,
  lookbackLevelDefault,
  lookbackLevelLabel,
  lookbackLevelOf,
  lookbackLevelParams,
  lookbackRateUsed,
} from '../lib/lookback-level.ts';
import { schemaDefaults } from '../params/schema.ts';
import { runParamsLayer } from '../lib/run-params.ts';

describe('Look-back levels', () => {
  it('are Off, Light, Standard and Thorough; a recording defaults to Off, a live stream to Standard', () => {
    expect(Object.keys(LOOKBACK_LEVELS)).toEqual(['off', 'light', 'standard', 'thorough']);
    expect(lookbackLevelDefault(false)).toBe('off');
    expect(lookbackLevelDefault(true)).toBe('standard');
    // The engine's default (what qc_eval runs with) is Standard's rate.
    const d = schemaDefaults().lookback;
    expect(lookbackLevelOf(d.enabled, d.rate)).toBe('standard');
    for (const l of Object.values(LOOKBACK_LEVELS)) expect(l.help.length).toBeGreaterThan(0);
  });

  it('map to lookback.enabled and lookback.rate, and back', () => {
    expect(lookbackLevelParams('off')).toEqual({ enabled: true, rate: 0 });
    expect(lookbackLevelParams('light')).toEqual({ enabled: true, rate: 0.5 });
    expect(lookbackLevelParams('standard')).toEqual({ enabled: true, rate: 1 });
    expect(lookbackLevelParams('thorough')).toEqual({ enabled: true, rate: 2 });
    for (const k of ['off', 'light', 'standard', 'thorough'] as const) {
      const p = lookbackLevelParams(k);
      expect(lookbackLevelOf(p.enabled, p.rate)).toBe(k);
    }
    // `lookback.enabled` off is rate 0 whatever the rate says: the level Off.
    expect(lookbackRateUsed(false, 2)).toBe(0);
    expect(lookbackRateUsed(true, 2)).toBe(2);
    expect(lookbackLevelOf(false, 0)).toBe('off');
    expect(lookbackLevelOf(false, 3)).toBe('off');
    // A rate no level has is custom.
    expect(lookbackLevelOf(true, 3)).toBe('custom');
    expect(lookbackLevelLabel('custom', 3)).toBe('Custom (3×)');
    expect(lookbackLevelLabel('light', 0.5)).toBe('Light');
  });

  it('read a setting or a record: anything unknown is no level', () => {
    expect(lookbackLevel('thorough')).toBe('thorough');
    expect(lookbackLevel('turbo')).toBeNull();
    expect(lookbackLevel(undefined)).toBeNull();
    expect(lookbackLevel('toString')).toBeNull();
  });

  it("a level's rate reaches the run's params layer", () => {
    const layer = runParamsLayer({
      lookback: true,
      lookbackRate: lookbackLevelParams('thorough').rate,
      factorSettle: false,
      visitMode: 'fixed',
      flatField: true,
      base: { lookback: { rate: 3, horizon_s: 300 } },
    });
    expect(layer.lookback).toEqual({ enabled: true, rate: 2, horizon_s: 300 });
  });
});
