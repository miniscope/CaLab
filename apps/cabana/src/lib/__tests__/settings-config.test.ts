import { describe, expect, it } from 'vitest';
import {
  currentConfigText,
  loadConfigText,
  loadedConfigName,
  params,
  setParam,
  sourceAt,
  useProjectDefaults,
} from '../settings-store.ts';
import { exampleProject } from '../examples/example-project.ts';

const SCALE = '/preprocess/arena/cm_per_px';
const WIN = '/preprocess/tracking/smoothing_window_s';

describe('config files', () => {
  it('a config written from the page loads back to the same params', () => {
    useProjectDefaults(null);
    setParam(WIN, 0.4);
    setParam('/qc/max_speed_cm_s', 60);
    const text = currentConfigText('round trip');
    const written = params();
    useProjectDefaults(null);
    expect(params().preprocess.tracking.smoothing_window_s).not.toBe(0.4);
    const r = loadConfigText(text, 'cfg.json');
    expect('message' in r).toBe(false);
    expect(params()).toEqual(written);
    expect(loadedConfigName()).toBe('cfg.json');
    expect(sourceAt(WIN)).toBe('file:cfg.json');
  });

  it('a file from another app is refused and changes nothing', () => {
    useProjectDefaults(null);
    const before = params();
    const r = loadConfigText(
      JSON.stringify({ format: 'calab-config', version: 2, app: 'cala', params: {} }),
      'x.json',
    );
    expect('message' in r).toBe(true);
    expect(params()).toEqual(before);
  });

  it('the project defaults are the lowest layer and a config written from them keeps their source', () => {
    useProjectDefaults(exampleProject());
    expect(params().preprocess.arena.cm_per_px).toBeCloseTo(0.1);
    expect(sourceAt(SCALE)).toBe('project');
    expect(currentConfigText()).toContain('cm_per_px');
    useProjectDefaults(null);
    expect(params().preprocess.arena.cm_per_px).toBeNull();
  });
});
