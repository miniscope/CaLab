import { describe, expect, it } from 'vitest';
import { MemoryDir } from '../memory-dir.ts';
import { existingDir, fileAt, projectRunSink } from '../project-io.ts';

describe('MemoryDir', () => {
  it('keeps bytes exactly, through reads and writes', async () => {
    const bin = Uint8Array.from([0, 255, 128, 10, 13, 0xc3]);
    const dir = MemoryDir.fromFiles('animal', [['a/b/data.npz', bin]]);
    const read = new Uint8Array(await (await fileAt(dir, 'a/b/data.npz')).arrayBuffer());
    expect(read).toEqual(bin);
    const run = await projectRunSink(
      await dir.getDirectoryHandle('a', { create: true }),
      'r1',
      'x',
    );
    await run.sink.writeFile('out.bin', async (s) => {
      await s.write(bin);
    });
    expect(dir.allFiles().get('a/runs/r1/out.bin')).toEqual(bin);
    expect([...dir.allFiles().keys()].sort()).toEqual(['a/b/data.npz', 'a/runs/r1/out.bin']);
  });

  it('says NotFoundError for a missing folder or file, as a folder handle does', async () => {
    const dir = new MemoryDir('animal');
    expect(await existingDir(dir, 'calab-project')).toBeNull();
    await expect(dir.getFileHandle('x.json')).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(fileAt(dir, 'x.json')).rejects.toThrow('not in the project folder');
  });

  it('a write is kept only on close, never on abort', async () => {
    const dir = new MemoryDir('animal');
    const w = await (await dir.getFileHandle('f.txt', { create: true })).createWritable();
    await w.write('half');
    await w.abort?.();
    expect(dir.allFiles().size).toBe(0);
  });
});
