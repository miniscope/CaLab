import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FrameSource } from '../lib/frame-source.ts';
import { UrlFile, reviveFile } from '../lib/url-file.ts';
import { loadExample, parseExampleManifest } from '../lib/example-recording.ts';
import { buildAvi, expectedPixels, type SynthOptions } from './synth-avi.ts';
import { fakeHost, pattern } from './fake-range-host.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);
afterEach(() => vi.unstubAllGlobals());

const BASE = 'https://example.test/v4';

describe('UrlFile', () => {
  it('slices like a Blob, over Range requests', async () => {
    const data = pattern(5000);
    const host = fakeHost({ [`${BASE}/a.bin`]: data });
    vi.stubGlobal('fetch', host.fetch);
    const f = new UrlFile(`${BASE}/a.bin`, 'a.bin', 5000);
    const blob = new Blob([data.slice().buffer]);
    for (const [a, b] of [
      [10, 20],
      [-100, undefined],
      [4990, 9999],
      [30, 10],
    ] as const) {
      expect(new Uint8Array(await f.slice(a, b).arrayBuffer())).toEqual(
        new Uint8Array(await blob.slice(a, b).arrayBuffer()),
      );
    }
    expect(host.requests.every((r) => r.range !== null)).toBe(true);
  });

  it('is revived after structured clone; files and other values pass through', () => {
    const f = new UrlFile(`${BASE}/0.avi`, '0.avi', 123);
    const back = reviveFile(structuredClone(f));
    expect(back).toBeInstanceOf(UrlFile);
    expect(back).toMatchObject({ url: f.url, name: '0.avi', size: 123 });
    const local = new File(['x'], 'x.avi');
    expect(reviveFile(local)).toBe(local);
  });
});

describe('a recording opened from a host', () => {
  /** Two synthetic AVIs and a metaData.json behind a manifest. */
  function hosted() {
    const opts: SynthOptions[] = [
      { width: 6, height: 4, frames: 5 },
      { width: 6, height: 4, frames: 4, frameOffset: 5 },
    ];
    const avis = opts.map(buildAvi);
    const meta = JSON.stringify({ frameRate: 20 });
    const manifest = {
      name: 'v4-example',
      files: [
        { path: 'metaData.json', size: meta.length },
        { path: '0.avi', size: avis[0].length },
        { path: '1.avi', size: avis[1].length },
      ],
    };
    const host = fakeHost({
      [`${BASE}/manifest.json`]: JSON.stringify(manifest),
      [`${BASE}/metaData.json`]: meta,
      [`${BASE}/0.avi`]: avis[0],
      [`${BASE}/1.avi`]: avis[1],
    });
    return { opts, host };
  }

  it('opens and reads every frame, also after a trip to a worker', async () => {
    const { opts, host } = hosted();
    vi.stubGlobal('fetch', host.fetch);
    const { name, entries } = await loadExample(`${BASE}/`, host.fetch);
    expect(name).toBe('v4-example');
    expect(entries.map((e) => e.relPath)).toEqual([
      'v4-example/metaData.json',
      'v4-example/0.avi',
      'v4-example/1.avi',
    ]);
    // What a worker receives: structured clones of the entries.
    const src = await FrameSource.open(structuredClone(entries));
    try {
      expect(src.info).toMatchObject({ frameCount: 9, width: 6, height: 4, fps: 20 });
      expect(src.info.fpsSource).toBe('metadata');
      const all = await src.readFrames(0, 9);
      for (let f = 0; f < 9; f++) {
        const o = f < 5 ? opts[0] : opts[1];
        expect(all.subarray(f * 24, (f + 1) * 24)).toEqual(expectedPixels(o, f));
      }
      // Random access (look-back) after the sequential read.
      expect(await src.readFrame(2)).toEqual(expectedPixels(opts[0], 2));
    } finally {
      src.dispose();
    }
  });

  it('names the file when the host fails', async () => {
    const { host } = hosted();
    vi.stubGlobal('fetch', host.fetch);
    const missing = new UrlFile(`${BASE}/missing.avi`, '0.avi', 100);
    await expect(FrameSource.open([{ file: missing, relPath: 'r/0.avi' }])).rejects.toThrow(
      /^0\.avi: HTTP 404/,
    );
  });
});

describe('parseExampleManifest', () => {
  it('accepts a name and files with sizes', () => {
    expect(parseExampleManifest({ name: 'rec', files: [{ path: 'a/0.avi', size: 10 }] })).toEqual({
      name: 'rec',
      files: [{ path: 'a/0.avi', size: 10 }],
    });
  });

  it.each([
    [null, /not an object/],
    [{ name: 'rec', files: [] }, /lists no files/],
    [{ name: '../x', files: [{ path: '0.avi', size: 1 }] }, /bad path/],
    [{ name: 'rec', files: [{ path: '../0.avi', size: 1 }] }, /bad path/],
    [{ name: 'rec', files: [{ path: '/0.avi', size: 1 }] }, /bad path/],
    [{ name: 'rec', files: [{ path: '0.avi', size: -1 }] }, /no valid size/],
    [{ name: 'rec', files: [{ path: '0.avi' }] }, /no valid size/],
  ])('rejects %j', (json, msg) => {
    expect(() => parseExampleManifest(json)).toThrow(msg);
  });

  it('reports an unreachable manifest', async () => {
    const host = fakeHost({});
    await expect(loadExample(BASE, host.fetch)).rejects.toThrow(/HTTP 404/);
    host.faults.push({ kind: 'network' });
    await expect(loadExample(BASE, host.fetch)).rejects.toThrow(/Could not reach/);
  });
});
