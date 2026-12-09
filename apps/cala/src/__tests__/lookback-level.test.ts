import { describe, expect, it } from 'vitest';
import {
  LOOKBACK_LEVEL_DEFAULT,
  LOOKBACK_LEVELS,
  lookbackLevel,
  lookbackLevelLabel,
  lookbackLevelOf,
  lookbackLevelParams,
} from '../lib/lookback-level.ts';
import { schemaDefaults } from '../params/schema.ts';
import { runParamsLayer } from '../lib/run-params.ts';

describe('Look-back levels', () => {
  it('are Off, Light, Standard and Thorough; Standard is the params default', () => {
    expect(Object.keys(LOOKBACK_LEVELS)).toEqual(['off', 'light', 'standard', 'thorough']);
    expect(LOOKBACK_LEVEL_DEFAULT).toBe('standard');
    const d = schemaDefaults().lookback;
    expect(lookbackLevelOf(d.enabled, d.rate)).toBe(LOOKBACK_LEVEL_DEFAULT);
    for (const l of Object.values(LOOKBACK_LEVELS)) expect(l.help.length).toBeGreaterThan(0);
  });

  it('map to lookback.enabled and lookback.rate, and back', () => {
    expect(lookbackLevelParams('off')).toEqual({ enabled: false });
    expect(lookbackLevelParams('light')).toEqual({ enabled: true, rate: 0.5 });
    expect(lookbackLevelParams('standard')).toEqual({ enabled: true, rate: 1 });
    expect(lookbackLevelParams('thorough')).toEqual({ enabled: true, rate: 2 });
    for (const k of ['light', 'standard', 'thorough'] as const) {
      const p = lookbackLevelParams(k);
      expect(lookbackLevelOf(p.enabled, p.rate!)).toBe(k);
    }
    // Off whatever the rate; on at a rate no level has is custom.
    expect(lookbackLevelOf(false, 2)).toBe('off');
    expect(lookbackLevelOf(true, 3)).toBe('custom');
    expect(lookbackLevelLabel('custom', 3)).toBe('Custom (3×)');
    expect(lookbackLevelLabel('light', 0.5)).toBe('Light');
  });

  it('read a setting or a record: anything unknown is the default', () => {
    expect(lookbackLevel('thorough')).toBe('thorough');
    expect(lookbackLevel('turbo')).toBe('standard');
    expect(lookbackLevel(undefined)).toBe('standard');
    expect(lookbackLevel('toString')).toBe('standard');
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
