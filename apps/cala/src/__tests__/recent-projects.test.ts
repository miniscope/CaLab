import { describe, expect, it } from 'vitest';
import { createMemoryRecentStore, MAX_RECENT, rememberProject } from '../lib/recent-projects.ts';

describe('recent projects', () => {
  const handle = (name: string, id = name) => ({
    name,
    isSameEntry: async (o: unknown) => (o as { id?: string }).id === id,
    id,
  });

  it('keeps the most recent first and refreshes a project opened again', async () => {
    const store = createMemoryRecentStore();
    const a = handle('mouse1', 'A');
    await rememberProject(store, a, null, new Date('2026-11-13T10:00:00Z'));
    await rememberProject(store, handle('mouse2', 'B'), null, new Date('2026-11-13T11:00:00Z'));
    await rememberProject(store, handle('mouse1', 'A'), null, new Date('2026-11-13T12:00:00Z'));
    const list = await store.list();
    expect(list.map((r) => r.name)).toEqual(['mouse1', 'mouse2']);
  });

  it('two folders with the same name stay two projects', async () => {
    const store = createMemoryRecentStore();
    await rememberProject(store, handle('mouse1', 'A'), null, new Date(1));
    await rememberProject(store, handle('mouse1', 'B'), null, new Date(2));
    expect(await store.list()).toHaveLength(2);
  });

  it('keeps at most MAX_RECENT', async () => {
    const store = createMemoryRecentStore();
    for (let i = 0; i < MAX_RECENT + 3; i++)
      await rememberProject(store, handle(`m${i}`), null, new Date(1000 * i));
    const list = await store.list();
    expect(list).toHaveLength(MAX_RECENT);
    expect(list[0].name).toBe(`m${MAX_RECENT + 2}`);
  });
});
