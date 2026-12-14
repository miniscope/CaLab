import { describe, expect, it } from 'vitest';
import { hasAdminRole, openView, viewsFor } from '../lib/access.ts';
import { ADMIN_VIEWS } from '../lib/types.ts';

describe('hasAdminRole', () => {
  it('needs the admin role in app_metadata', () => {
    expect(hasAdminRole({ app_metadata: { role: 'admin' } })).toBe(true);
    expect(hasAdminRole({ app_metadata: { role: 'user' } })).toBe(false);
    expect(hasAdminRole({ app_metadata: {} })).toBe(false);
    expect(hasAdminRole({})).toBe(false);
    expect(hasAdminRole(null)).toBe(false);
  });
});

describe('viewsFor', () => {
  it('opens every view for an admin of the community project', () => {
    expect(viewsFor(true, false)).toEqual(ADMIN_VIEWS);
    expect(viewsFor(true, true)).toEqual(ADMIN_VIEWS);
  });

  it('opens only shares and legacy donations for an admin of the donation project alone', () => {
    expect(viewsFor(false, true)).toEqual(['shares', 'donations']);
  });

  it('opens nothing without an admin role', () => {
    expect(viewsFor(false, false)).toEqual([]);
  });
});

describe('openView', () => {
  it('keeps a view the viewer may open', () => {
    expect(openView('donations', ['shares', 'donations'])).toBe('donations');
    expect(openView('usage', ADMIN_VIEWS)).toBe('usage');
  });

  it('falls back to the first allowed view', () => {
    expect(openView('overview', ['shares', 'donations'])).toBe('shares');
  });

  it('keeps the requested view while nothing is allowed yet', () => {
    expect(openView('usage', [])).toBe('usage');
  });
});
