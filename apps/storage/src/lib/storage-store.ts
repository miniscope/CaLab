// What the signed-in user sees: their labs, the limits, the chosen space
// (personal or one lab) and its shares. Lists come straight from the tables
// (RLS); the limits from the `share` edge function.

import { createSignal } from 'solid-js';
import type { Lab, LabMember, Share, ShareLimits, UsageLimit } from '@calab/community';
import { api } from './api.ts';
import type { SpaceLimits } from './staged.ts';

/** The chosen space: null for the personal space, else a lab id. */
export type SpaceId = string | null;

export const PERSONAL_NAME = 'your personal space';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export type StorageStore = ReturnType<typeof createStorageStore>;

export function createStorageStore() {
  const [labs, setLabs] = createSignal<Lab[]>([]);
  const [limits, setLimits] = createSignal<ShareLimits | null>(null);
  const [space, setSpaceSignal] = createSignal<SpaceId>(null);
  const [shares, setShares] = createSignal<Share[]>([]);
  /** Members of the chosen lab (empty for the personal space), for "uploaded by". */
  const [members, setMembers] = createSignal<LabMember[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  /** Bumped on each shares load, so a slow answer for another space is dropped. */
  let sharesToken = 0;

  const lab = (id: SpaceId): Lab | null => (id ? (labs().find((l) => l.id === id) ?? null) : null);
  const spaceName = (id: SpaceId = space()): string =>
    id ? (lab(id)?.name ?? 'this lab') : PERSONAL_NAME;

  /** Limit and usage of one space (null until the limits are loaded). */
  const usage = (id: SpaceId = space()): UsageLimit | null => {
    const l = limits();
    if (!l) return null;
    if (!id) return l.personal;
    return l.labs.find((x) => x.lab_id === id) ?? null;
  };

  /** The limits a new share in the chosen space must meet. */
  const spaceLimits = (): SpaceLimits | null => {
    const l = limits();
    const u = usage();
    return l && u ? { limits: l, space: u, spaceName: spaceName() } : null;
  };

  async function loadShares(): Promise<void> {
    const token = ++sharesToken;
    const id = space();
    try {
      const [rows, people] = await Promise.all([
        api.listShares({ lab_id: id }),
        id ? api.listLabMembers(id) : Promise.resolve([]),
      ]);
      if (token !== sharesToken) return;
      setShares(rows.filter((s) => s.status !== 'deleted'));
      setMembers(people);
    } catch (err) {
      if (token === sharesToken) setError(errorText(err));
    }
  }

  async function loadLimits(): Promise<void> {
    try {
      setLimits(await api.getShareLimits());
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function loadLabs(): Promise<void> {
    try {
      const rows = await api.listLabs();
      setLabs(rows);
      // The chosen lab is gone (removed from it): back to the personal space.
      const id = space();
      if (id && !rows.some((l) => l.id === id)) setSpaceSignal(null);
    } catch (err) {
      setError(errorText(err));
    }
  }

  /** Reload labs, limits and the chosen space's shares. */
  async function refresh(): Promise<void> {
    setLoading(true);
    setError(null);
    await Promise.all([loadLabs(), loadLimits()]);
    await loadShares();
    setLoading(false);
  }

  /** Who uploaded a share: "you", the uploader's email, or "another member". */
  const uploaderName = (share: Share, me: string | null): string => {
    if (share.user_id === me) return 'you';
    return (
      share.uploader_email ??
      members().find((m) => m.user_id === share.user_id)?.email ??
      'another member'
    );
  };

  /** Reload the shares and the limits (after an upload or a delete). */
  async function refreshShares(): Promise<void> {
    setError(null);
    await Promise.all([loadShares(), loadLimits()]);
  }

  function setSpace(id: SpaceId): void {
    if (id === space()) return;
    setSpaceSignal(id);
    setShares([]);
    setMembers([]);
    void loadShares();
  }

  return {
    labs,
    limits,
    space,
    setSpace,
    shares,
    members,
    loading,
    error,
    lab,
    spaceName,
    usage,
    spaceLimits,
    uploaderName,
    refresh,
    refreshShares,
    loadLabs,
    loadLimits,
  };
}
