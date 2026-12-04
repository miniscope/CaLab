import { describe, it, expect } from 'vitest';
import { analysisTabs, nextTabForRunState, shownTab } from '../analysis-tab.ts';

describe('nextTabForRunState', () => {
  it('a fresh start shows Asymptote', () => {
    expect(nextTabForRunState('running', 'idle', 'results')).toBe('asymptote');
    expect(nextTabForRunState('running', 'complete', 'results')).toBe('asymptote');
    expect(nextTabForRunState('running', 'idle', 'asymptote')).toBe('asymptote');
  });

  it('resuming a paused run keeps the current tab', () => {
    expect(nextTabForRunState('running', 'paused', 'results')).toBe('results');
  });

  it('a finished or stopped run moves Asymptote to Results', () => {
    expect(nextTabForRunState('complete', 'running', 'asymptote')).toBe('results');
    expect(nextTabForRunState('complete', 'stopping', 'asymptote')).toBe('results');
  });

  it('never moves a user off the Kernel tab', () => {
    expect(nextTabForRunState('running', 'idle', 'kernel')).toBe('kernel');
    expect(nextTabForRunState('complete', 'running', 'kernel')).toBe('kernel');
  });
});

describe('the Sessions tab', () => {
  it('is listed only for a load of several sessions', () => {
    expect(analysisTabs(false)).toEqual(['asymptote', 'kernel', 'results']);
    expect(analysisTabs(true)).toEqual(['asymptote', 'kernel', 'sessions', 'results']);
  });

  it('falls back to Asymptote once the load is one session', () => {
    expect(shownTab('sessions', false)).toBe('asymptote');
    expect(shownTab('sessions', true)).toBe('sessions');
    expect(shownTab('kernel', false)).toBe('kernel');
  });

  it('is never left by a run-state move', () => {
    expect(nextTabForRunState('running', 'idle', 'sessions')).toBe('sessions');
    expect(nextTabForRunState('complete', 'running', 'sessions')).toBe('sessions');
  });
});
