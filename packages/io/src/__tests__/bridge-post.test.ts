import { afterEach, describe, it, expect, vi } from 'vitest';
import { postActivityToBridge } from '../bridge.ts';

function respondWith(status: number): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(null, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('postActivityToBridge', () => {
  const data = new Float32Array([1, 2]);

  it('posts to the named route', async () => {
    const fetchMock = respondWith(200);
    await expect(
      postActivityToBridge('http://127.0.0.1:1', data, [1, 2], 'cadecon/activity_fit', true),
    ).resolves.toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://127.0.0.1:1/api/v1/results/cadecon/activity_fit',
    );
  });

  it('returns false on a 404 for an optional array (bridge predates it)', async () => {
    respondWith(404);
    await expect(
      postActivityToBridge('http://127.0.0.1:1', data, [1, 2], 'cadecon/activity_fit', true),
    ).resolves.toBe(false);
  });

  it('still throws on any other failure of an optional array', async () => {
    respondWith(500);
    await expect(
      postActivityToBridge('http://127.0.0.1:1', data, [1, 2], 'cadecon/activity_fit', true),
    ).rejects.toThrow('500');
  });

  it('throws on a 404 for a required array', async () => {
    respondWith(404);
    await expect(postActivityToBridge('http://127.0.0.1:1', data, [1, 2])).rejects.toThrow('404');
  });
});
