import { describe, expect, it } from 'vitest';
import {
  emptyLayers,
  type Layers,
  resetValue,
  resolveLayers,
  setSettings,
  setValue,
  sourceOf,
} from '../param-layers.ts';
import { schemaDefaults } from '../../params/schema.ts';

const SCALE = '/preprocess/arena/cm_per_px';
const WIN = '/preprocess/tracking/smoothing_window_s';

describe('param layers', () => {
  it('with no layer the params are the schema defaults', () => {
    expect(resolveLayers(emptyLayers())).toEqual(schemaDefaults());
    expect(sourceOf(emptyLayers(), SCALE)).toBe('default');
  });

  it('the page overrides a loaded file, which overrides the project; sources say which', () => {
    let l = emptyLayers();
    l = { ...l, project: { preprocess: { arena: { cm_per_px: 0.1 } } } };
    expect(resolveLayers(l).preprocess.arena.cm_per_px).toBe(0.1);
    expect(sourceOf(l, SCALE)).toBe('project');
    l = { ...l, file: { name: 'a.json', layer: { preprocess: { arena: { cm_per_px: 0.2 } } } } };
    expect(resolveLayers(l).preprocess.arena.cm_per_px).toBe(0.2);
    expect(sourceOf(l, SCALE)).toBe('file:a.json');
    l = setValue(l, SCALE, 0.3);
    expect(resolveLayers(l).preprocess.arena.cm_per_px).toBe(0.3);
    expect(sourceOf(l, SCALE)).toBe('ui');
  });

  it('a value the project does not set keeps its default under other edits', () => {
    const l = setValue(emptyLayers(), SCALE, 0.3);
    expect(resolveLayers(l).preprocess.tracking.smoothing_window_s).toBe(
      schemaDefaults().preprocess.tracking.smoothing_window_s,
    );
    expect(sourceOf(l, WIN)).toBe('default');
  });

  it('reset removes the value from every layer', () => {
    let l: Layers = {
      project: { preprocess: { arena: { cm_per_px: 0.1 } } },
      file: { name: 'a.json', layer: { preprocess: { arena: { cm_per_px: 0.2 } } } },
      ui: {},
    };
    l = setValue(l, SCALE, 0.3);
    const r = resetValue(l, SCALE);
    expect(resolveLayers(r).preprocess.arena.cm_per_px).toBeNull();
    expect(sourceOf(r, SCALE)).toBe('default');
  });

  it('setSettings lists what the layers set, with sources, sorted', () => {
    let l: Layers = { ...emptyLayers(), project: { preprocess: { arena: { cm_per_px: 0.1 } } } };
    l = setValue(l, WIN, 0.5);
    const s = setSettings(l);
    expect(s.sources).toEqual({ [SCALE]: 'project', [WIN]: 'ui' });
    expect(s.params).toEqual({
      preprocess: { arena: { cm_per_px: 0.1 }, tracking: { smoothing_window_s: 0.5 } },
    });
  });

  it('a value set equal to the default is still kept', () => {
    const d = schemaDefaults().preprocess.tracking.smoothing_window_s;
    const s = setSettings(setValue(emptyLayers(), WIN, d));
    expect(s.sources[WIN]).toBe('ui');
  });
});
