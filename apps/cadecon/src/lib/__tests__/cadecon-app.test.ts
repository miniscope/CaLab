import { describe, expect, it } from 'vitest';
import { checkLayer } from '@calab/core';
import { appArtifact, registeredApp } from '@calab/project';
import { CADECON_DEFAULTS, CADECON_PARAMS_SCHEMA_DOC } from '../cadecon-params.ts';
import { CADECON_SPEC, currentParams, paramSources } from '../cadecon-app.ts';
import { setMaxIterations } from '../algorithm-store.ts';

describe('CaDecon in the project layer', () => {
  it('registers its step kind and its stream artifact', () => {
    expect(registeredApp('cadecon')).toBe(CADECON_SPEC);
    expect(CADECON_SPEC.stepKinds).toEqual(['session']);
    expect(appArtifact(CADECON_SPEC, 'cadecon-activity')).toEqual({
      name: 'cadecon-activity',
      file: 'cadecon-activity.npz',
      scope: 'stream',
    });
    expect(CADECON_SPEC.params).toMatchObject({ version: 1, schemaName: 'cadecon-params' });
  });

  it('starts the stores from the schema defaults, which the schema accepts', () => {
    const now = currentParams();
    // The number of subsets defaults to one per solver worker (a machine fact).
    expect({ ...now, subsets: { ...now.subsets, num_subsets: null } }).toEqual(CADECON_DEFAULTS);
    const check = checkLayer(CADECON_PARAMS_SCHEMA_DOC, now);
    expect(check.errors).toEqual([]);
    expect(check.unknown).toEqual([]);
  });

  it('names a changed setting ui and an untouched one default', () => {
    setMaxIterations(12);
    const s = paramSources(currentParams());
    expect(s['/algorithm/max_iterations']).toBe('ui');
    expect(s['/convergence/tol']).toBe('default');
    expect(s['/subsets/num_subsets']).toBe('default');
    setMaxIterations(CADECON_DEFAULTS.algorithm.max_iterations);
  });
});
