import { beforeEach, describe, expect, it, vi } from 'vitest';

const inserted: Array<{ event_name: string; event_data: unknown }> = [];
/** Bodies sent to the geo-session function, in order. */
const sessionBodies: Array<Record<string, unknown>> = [];
let release: (() => void) | null = null;
let failInit = false;

vi.mock('../supabase.ts', () => ({
  supabaseEnabled: true,
  communityCaptchaSiteKey: undefined,
  supabaseUrl: undefined,
  supabaseAnonKey: undefined,
  getSupabase: vi.fn(async () => ({
    from: () => ({
      insert: vi.fn(async (row: { event_name: string; event_data: unknown }) => {
        inserted.push(row);
        return {};
      }),
    }),
    functions: {
      invoke: vi.fn(
        (_name: string, options: { body: Record<string, unknown> }) =>
          new Promise((resolve) => {
            sessionBodies.push(options.body);
            release = () =>
              resolve(
                failInit
                  ? { data: null, error: new Error('x') }
                  : { data: { session_id: 's1' }, error: null },
              );
          }),
      ),
    },
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null } })),
      signInAnonymously: vi.fn(async () => ({ data: { session: { access_token: 't' } } })),
      onAuthStateChange: vi.fn(),
    },
  })),
}));

type Mod = typeof import('../analytics.ts');

async function load(): Promise<Mod> {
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

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('events fired before the session exists', () => {
  beforeEach(() => {
    inserted.length = 0;
    release = null;
    failInit = false;
  });

  it('are queued and sent, in order, once the session is created', async () => {
    const m = await load();
    const init = m.initSession('cala', 't');
    await flush();
    void m.trackEvent('webgpu_info', { adapter: 'hardware' });
    void m.trackEvent('file_imported', { extension: 'avi' });
    await flush();
    expect(inserted).toHaveLength(0);
    release?.();
    await init;
    await flush();
    expect(inserted.map((r) => r.event_name)).toEqual(['webgpu_info', 'file_imported']);
  });

  it('send nothing (device_info, run memory fields included) when analytics are off', async () => {
    const m = await load();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k === 'calab_analytics_off' ? '1' : null),
      setItem: () => {},
      removeItem: () => {},
    });
    const init = m.initSession('cala', 't');
    await flush();
    void m.trackEvent('device_info', { os: 'macos', cores: 8 });
    void m.trackEvent('run_finished', { peak_wasm_mb: 1 });
    release?.();
    await init;
    await flush();
    expect(inserted).toHaveLength(0);
  });

  it('are dropped when the session cannot be created', async () => {
    failInit = true;
    const m = await load();
    const init = m.initSession('cala', 't');
    await flush();
    void m.trackEvent('webgpu_info', { adapter: 'none' });
    release?.();
    await init;
    await flush();
    void m.trackEvent('file_imported', {});
    await flush();
    expect(inserted).toHaveLength(0);
  });

  it('are not queued when no session start was attempted, and the queue is bounded', async () => {
    const m = await load();
    void m.trackEvent('webgpu_info', {});
    await flush();
    const init = m.initSession('cala', 't');
    await flush();
    for (let i = 0; i < 40; i++) void m.trackEvent('file_imported', { i });
    release?.();
    await init;
    await flush();
    expect(inserted).toHaveLength(25);
  });
});

describe('session fields sent to geo-session', () => {
  beforeEach(() => {
    sessionBodies.length = 0;
    release = null;
    failInit = false;
  });

  /** Start a session with the browser globals as stubbed and return the body sent. */
  async function sentBody(m: Mod, appVersion?: string): Promise<Record<string, unknown>> {
    const init = m.initSession('cala', appVersion);
    await flush();
    release?.();
    await init;
    expect(sessionBodies).toHaveLength(1);
    return sessionBodies[0];
  }

  it('are sent as they are when they fit what the function accepts', async () => {
    const m = await load();
    vi.stubGlobal('window', { screen: { width: 1920, height: 1080 } });
    vi.stubGlobal('document', {
      referrer: 'https://www.example.org/some/page?q=1',
      addEventListener: () => {},
      visibilityState: 'visible',
    });
    expect(await sentBody(m, 'v2.26.0')).toMatchObject({
      app_name: 'cala',
      app_version: 'v2.26.0',
      screen_width: 1920,
      screen_height: 1080,
      user_agent_family: 'Chrome',
      referrer_domain: 'www.example.org',
    });
  });

  it('are sent as null when they do not fit, so the session is still recorded', async () => {
    const m = await load();
    vi.stubGlobal('window', { screen: { width: 1e9, height: 1080.5 } });
    vi.stubGlobal('document', {
      referrer: 'android-app://com.example%20app/',
      addEventListener: () => {},
      visibilityState: 'visible',
    });
    expect(await sentBody(m, 'release candidate ' + '1'.repeat(64))).toMatchObject({
      app_name: 'cala',
      app_version: null,
      screen_width: null,
      screen_height: null,
      referrer_domain: null,
    });
  });

  it('send a null version and referrer when there is none', async () => {
    const m = await load();
    expect(await sentBody(m)).toMatchObject({ app_version: null, referrer_domain: null });
  });
});
