// What the signed-in user sees: their limits and usage, and their shares.
// The list comes straight from the table (RLS); the limits from the `share`
// edge function.

import { createSignal } from 'solid-js';
import type { Share, ShareLimits } from '@calab/community';
import { api } from './api.ts';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export type StorageStore = ReturnType<typeof createStorageStore>;

/** The store of one signed-in user (`userId`). */
export function createStorageStore(userId: string) {
  const [limits, setLimits] = createSignal<ShareLimits | null>(null);
  const [shares, setShares] = createSignal<Share[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  async function loadShares(): Promise<void> {
    try {
      const rows = await api.listShares();
      // RLS hands an admin every share; this page lists only the user's own.
      setShares(rows.filter((s) => s.user_id === userId && s.status !== 'deleted'));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function loadLimits(): Promise<void> {
    try {
      setLimits(await api.getShareLimits());
    } catch (err) {
      setError(errorText(err));
    }
  }

  /** Reload the limits and the shares. */
  async function refresh(): Promise<void> {
    setLoading(true);
    setError(null);
    await Promise.all([loadShares(), loadLimits()]);
    setLoading(false);
  }

  /** Reload the shares and the limits (after an upload or a delete). */
  async function refreshShares(): Promise<void> {
    setError(null);
    await Promise.all([loadShares(), loadLimits()]);
  }

  return { limits, shares, loading, error, refresh, refreshShares, loadLimits };
}
