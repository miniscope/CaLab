import { describe, expect, it } from 'vitest';
import { sha256File } from '../share-hash.ts';

const enc = new TextEncoder();

async function subtleHex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('sha256File', () => {
  it('matches the FIPS 180-2 test vectors', async () => {
    expect(await sha256File(new Blob([]))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(await sha256File(new Blob([enc.encode('abc')]))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(
      await sha256File(
        new Blob([enc.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')]),
        { sliceBytes: 7 },
      ),
    ).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
    // One million 'a', in 64 KiB slices.
    expect(
      await sha256File(new Blob([new Uint8Array(1_000_000).fill(97)]), { sliceBytes: 65_536 }),
    ).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  });

  it('agrees with crypto.subtle for any slice size', async () => {
    const bytes = new Uint8Array(10_007);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
    const expected = await subtleHex(bytes);
    for (const sliceBytes of [1, 63, 64, 65, 4096, 10_007, 1 << 20]) {
      expect(await sha256File(new Blob([bytes]), { sliceBytes })).toBe(expected);
    }
    expect(await sha256File(new Blob([bytes]))).toBe(expected);
  });

  it('reports progress per slice', async () => {
    const progress: [number, number][] = [];
    await sha256File(new Blob([new Uint8Array(10)]), {
      sliceBytes: 4,
      onProgress: (d, t) => progress.push([d, t]),
    });
    expect(progress).toEqual([
      [0, 10],
      [4, 10],
      [8, 10],
      [10, 10],
    ]);
  });

  it('reads one slice at a time', async () => {
    const blob = new Blob([new Uint8Array(100)]);
    const sizes: number[] = [];
    const slice = blob.slice.bind(blob);
    blob.slice = (start?: number, end?: number) => {
      const s = slice(start, end);
      sizes.push(s.size);
      return s;
    };
    await sha256File(blob, { sliceBytes: 32 });
    expect(sizes).toEqual([32, 32, 32, 4]);
  });

  it('stops when aborted', async () => {
    const ac = new AbortController();
    const done = sha256File(new Blob([new Uint8Array(100)]), {
      sliceBytes: 10,
      signal: ac.signal,
      onProgress: (d) => {
        if (d === 30) ac.abort();
      },
    });
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
  });
});
