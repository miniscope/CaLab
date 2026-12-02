import { describe, expect, it } from 'vitest';
import { RangeReader, type RangeReaderOptions } from '../lib/range-reader.ts';
import { fakeHost, pattern } from './fake-range-host.ts';

const URL_A = 'https://host.test/rec/0.avi';
const SIZE = 10_000;

function setup(options: RangeReaderOptions = {}) {
  const data = pattern(SIZE);
  const host = fakeHost({ [URL_A]: data });
  const reader = new RangeReader(URL_A, SIZE, '0.avi', {
    fetch: host.fetch,
    minFetchBytes: 1000,
    cacheBytes: 8000,
    sleep: async () => {},
    ...options,
  });
  return { data, host, reader };
}

describe('RangeReader', () => {
  it('reads a range with one Range request', async () => {
    const { data, host, reader } = setup();
    expect(await reader.read(2000, 5000)).toEqual(data.slice(2000, 5000));
    expect(host.requests).toEqual([{ url: URL_A, range: 'bytes=2000-4999' }]);
  });

  it('bypasses the browser HTTP cache', async () => {
    const { host } = setup();
    const inits: (RequestInit | undefined)[] = [];
    const spy: typeof fetch = (input, init) => (inits.push(init), host.fetch(input, init));
    const spied = new RangeReader(URL_A, SIZE, '0.avi', { fetch: spy, minFetchBytes: 1000 });
    await spied.read(0, 10);
    expect(inits.map((i) => i?.cache)).toEqual(['no-store']);
  });

  it('reports the bytes of every response body', async () => {
    const got: number[] = [];
    const { reader } = setup({ onBytes: (n) => got.push(n) });
    await reader.read(5, 15);
    await reader.read(2500, 2600);
    expect(got).toEqual([1000, 1000]);
  });

  it('serves small reads from one block fetched ahead', async () => {
    const { data, host, reader } = setup();
    expect(await reader.read(10, 64)).toEqual(data.slice(10, 64));
    expect(await reader.read(100, 108)).toEqual(data.slice(100, 108));
    expect(await reader.read(900, 1000)).toEqual(data.slice(900, 1000));
    expect(host.requests.map((r) => r.range)).toEqual(['bytes=10-1009']);
  });

  it('fetches a header read at byte 0 as asked, and keeps it', async () => {
    const { data, host, reader } = setup();
    expect(await reader.read(0, 64)).toEqual(data.slice(0, 64));
    expect(await reader.read(8, 16)).toEqual(data.slice(8, 16));
    expect(host.requests.map((r) => r.range)).toEqual(['bytes=0-63']);
  });

  it('returns bytes the caller owns', async () => {
    const { reader } = setup();
    const a = await reader.read(0, 10);
    a.fill(255);
    expect((await reader.read(0, 10))[0]).toBe(0);
  });

  it('reads the next range ahead when reading sequentially', async () => {
    const { data, host, reader } = setup({ readAheadBytes: 1500 });
    await reader.read(0, 1500);
    await reader.read(1500, 3000); // sequential: also starts 3000..4500
    expect(await reader.read(3000, 4500)).toEqual(data.slice(3000, 4500));
    expect(host.requests.map((r) => r.range)).toEqual([
      'bytes=0-1499',
      'bytes=3000-4499',
      'bytes=1500-2999',
      'bytes=4500-5999',
    ]);
  });

  it('keeps the read-ahead window of ranges in flight', async () => {
    const { host, reader } = setup({ readAheadBytes: 3000 });
    await reader.read(0, 1000);
    await reader.read(1000, 2000); // sequential: starts 2000..3000, 3000..4000, 4000..5000
    await reader.read(2000, 3000); // served ahead; starts 5000..6000
    expect(host.requests.map((r) => r.range)).toEqual([
      'bytes=0-999',
      'bytes=2000-2999',
      'bytes=3000-3999',
      'bytes=4000-4999',
      'bytes=1000-1999',
      'bytes=5000-5999',
    ]);
  });

  it('sends later requests to the address the URL redirected to', async () => {
    const cdn = 'https://cdn.test/signed/0.avi?sig=1';
    const data = pattern(SIZE);
    const host = fakeHost({ [cdn]: data }, { [URL_A]: cdn });
    const reader = new RangeReader(URL_A, SIZE, '0.avi', {
      fetch: host.fetch,
      minFetchBytes: 1000,
    });
    expect(await reader.read(0, 2000)).toEqual(data.slice(0, 2000));
    expect(await reader.read(5000, 7000)).toEqual(data.slice(5000, 7000));
    expect(host.requests.map((r) => r.url)).toEqual([URL_A, cdn]);
  });

  it('asks the URL again when the redirect address fails', async () => {
    const cdn = 'https://cdn.test/signed/0.avi?sig=1';
    const data = pattern(SIZE);
    const host = fakeHost({ [cdn]: data }, { [URL_A]: cdn });
    const waits: number[] = [];
    const reader = new RangeReader(URL_A, SIZE, '0.avi', {
      fetch: host.fetch,
      minFetchBytes: 1000,
      sleep: async (ms) => void waits.push(ms),
    });
    await reader.read(0, 2000);
    host.faults.push({ kind: 'status', status: 403 }); // the signed address expired
    expect(await reader.read(5000, 7000)).toEqual(data.slice(5000, 7000));
    expect(host.requests.map((r) => r.url)).toEqual([URL_A, cdn, URL_A]);
    expect(waits).toEqual([]);
  });

  it('completes a short read with further requests', async () => {
    const { data, host, reader } = setup();
    host.faults.push({ kind: 'short', bytes: 700 }, { kind: 'short', bytes: 300 });
    expect(await reader.read(2000, 4000)).toEqual(data.slice(2000, 4000));
    expect(host.requests.map((r) => r.range)).toEqual([
      'bytes=2000-3999',
      'bytes=2700-3999',
      'bytes=3000-3999',
    ]);
  });

  it('fails when the host returns no bytes', async () => {
    const { host, reader } = setup();
    host.faults.push({ kind: 'short', bytes: 500 }, { kind: 'short', bytes: 0 });
    await expect(reader.read(2000, 4000)).rejects.toThrow(/0\.avi: the host returned no bytes/);
  });

  it('reports a 416 as a file shorter than listed', async () => {
    // Listed as 20 000 bytes; the host holds 10 000.
    const host = fakeHost({ [URL_A]: pattern(SIZE) });
    const reader = new RangeReader(URL_A, 2 * SIZE, '0.avi', { fetch: host.fetch });
    await expect(reader.read(15_000, 18_000)).rejects.toThrow(/HTTP 416/);
  });

  it('retries a network error, then succeeds', async () => {
    const { data, host, reader } = setup();
    host.faults.push({ kind: 'network' }, { kind: 'network' });
    expect(await reader.read(2000, 4000)).toEqual(data.slice(2000, 4000));
    expect(host.requests).toHaveLength(3);
  });

  it('fails after the retries on a persistent network error', async () => {
    const { host, reader } = setup({ retries: 1 });
    host.faults.push({ kind: 'network' }, { kind: 'network' });
    await expect(reader.read(2000, 4000)).rejects.toThrow(
      /0\.avi: network error reading bytes 2000\.\.4000: Failed to fetch/,
    );
    expect(host.requests).toHaveLength(2);
  });

  it('waits longer before each retry', async () => {
    const waits: number[] = [];
    const { host, reader } = setup({
      retryDelayMs: 100,
      sleep: async (ms) => void waits.push(ms),
    });
    host.faults.push({ kind: 'network' }, { kind: 'status', status: 503 });
    await reader.read(2000, 4000);
    expect(waits).toEqual([100, 200]);
  });

  it('does not retry a 404', async () => {
    const { host, reader } = setup();
    host.faults.push({ kind: 'status', status: 404 });
    await expect(reader.read(2000, 4000)).rejects.toThrow(/HTTP 404/);
    expect(host.requests).toHaveLength(1);
  });

  it('refuses a host that ignores Range', async () => {
    const { host, reader } = setup();
    host.faults.push({ kind: 'ignore-range' });
    await expect(reader.read(2000, 4000)).rejects.toThrow(/ignored the Range request/);
  });

  it('asks again after a cached block failed', async () => {
    const { data, host, reader } = setup({ retries: 0 });
    host.faults.push({ kind: 'network' });
    await expect(reader.read(0, 10)).rejects.toThrow(/network error/);
    expect(await reader.read(0, 10)).toEqual(data.slice(0, 10));
  });

  it('keeps the cache within its byte budget', async () => {
    const { host, reader } = setup();
    // Nine small reads in separate blocks: nine 1000-byte blocks, budget 8000.
    for (let k = 0; k < 9; k++) await reader.read(k * 1000 + 5, k * 1000 + 10);
    await reader.read(5, 10); // block 0 was evicted
    expect(host.requests).toHaveLength(10);
    await reader.read(8005, 8010); // still cached
    expect(host.requests).toHaveLength(10);
  });

  it('rejects ranges outside the file', async () => {
    const { reader } = setup();
    await expect(reader.read(-1, 5)).rejects.toThrow(RangeError);
    await expect(reader.read(5, 4)).rejects.toThrow(RangeError);
    await expect(reader.read(0, SIZE + 1)).rejects.toThrow(RangeError);
    expect(await reader.read(SIZE, SIZE)).toHaveLength(0);
  });
});
