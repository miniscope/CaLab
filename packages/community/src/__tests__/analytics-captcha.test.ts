import { beforeEach, describe, expect, it, vi } from 'vitest';

const signInAnonymously = vi.fn(async (_credentials?: { options?: { captchaToken?: string } }) => ({
  data: { session: { access_token: 't' } },
  error: null,
}));
const invoke = vi.fn(async (_name: string, _options: unknown) => ({
  data: { session_id: 's1' },
  error: null,
}));
let storedSession: { access_token: string } | null = null;
const backgroundTurnstileToken = vi.fn(async (_siteKey: string): Promise<string | null> => null);

// supabase.ts as it is with CAPTCHA protection on in the community project.
vi.mock('../supabase.ts', () => ({
  supabaseEnabled: true,
  communityCaptchaSiteKey: 'site-key',
  supabaseUrl: undefined,
  supabaseAnonKey: undefined,
  getSupabase: vi.fn(async () => ({
    from: () => ({ insert: vi.fn(async () => ({})) }),
    functions: { invoke },
    auth: {
      getSession: vi.fn(async () => ({ data: { session: storedSession } })),
      signInAnonymously,
      onAuthStateChange: vi.fn(),
    },
  })),
}));
vi.mock('../turnstile.ts', () => ({ backgroundTurnstileToken }));

async function load(): Promise<typeof import('../analytics.ts')> {
  vi.resetModules();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('window', { screen: { width: 1, height: 1 } });
  vi.stubGlobal('document', {
    referrer: '',
    addEventListener: () => {},
    visibilityState: 'visible',
  });
  vi.stubGlobal('navigator', { userAgent: 'Chrome/1', doNotTrack: null });
  return import('../analytics.ts');
}

describe('the anonymous sign-in of analytics in a project with a CAPTCHA', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storedSession = null;
  });

  it('carries the token of a background check', async () => {
    backgroundTurnstileToken.mockResolvedValueOnce('token-1');
    const m = await load();
    await m.initSession('cala', 't');
    expect(backgroundTurnstileToken).toHaveBeenCalledExactlyOnceWith('site-key');
    expect(signInAnonymously).toHaveBeenCalledExactlyOnceWith({
      options: { captchaToken: 'token-1' },
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('is not attempted, and no session is recorded, when the check gives no token', async () => {
    const m = await load();
    await m.initSession('cala', 't');
    expect(backgroundTurnstileToken).toHaveBeenCalledTimes(1);
    expect(signInAnonymously).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('runs no check for a browser that has a session', async () => {
    storedSession = { access_token: 'kept' };
    const m = await load();
    await m.initSession('cala', 't');
    expect(backgroundTurnstileToken).not.toHaveBeenCalled();
    expect(signInAnonymously).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('runs no check when analytics are off', async () => {
    const m = await load();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k === 'calab_analytics_off' ? '1' : null),
      setItem: () => {},
      removeItem: () => {},
    });
    await m.initSession('cala', 't');
    expect(backgroundTurnstileToken).not.toHaveBeenCalled();
  });
});
