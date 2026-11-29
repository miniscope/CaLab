import { afterEach, describe, expect, it } from 'vitest';
import { focusPageTitle } from '../lib/focus.ts';

describe('focusPageTitle', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('focuses the title when nothing has focus', () => {
    document.body.innerHTML = '<h1>Cala</h1><button id="b">x</button>';
    focusPageTitle();
    expect(document.activeElement?.tagName).toBe('H1');
  });

  it('leaves focus on a control the user already moved to', () => {
    document.body.innerHTML = '<h1>Cala</h1><button id="b">x</button>';
    document.getElementById('b')!.focus();
    focusPageTitle();
    expect(document.activeElement?.id).toBe('b');
  });
});
