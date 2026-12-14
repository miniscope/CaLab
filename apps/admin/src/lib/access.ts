// Who may open which views of the panel.

import { ADMIN_VIEWS, OWN_DATA_VIEWS, type AdminView } from './types.ts';

/** True when the account carries the admin role of its Supabase project. */
export function hasAdminRole(
  account: { app_metadata?: Record<string, unknown> } | null | undefined,
): boolean {
  return account?.app_metadata?.role === 'admin';
}

/**
 * The views a viewer may open: every view for an admin of the community
 * project; only the views that read the donation project for an admin of that
 * project alone; none otherwise. Each project's database enforces its own
 * admin role (RLS and the edge functions), so this decides what the panel
 * offers, not what a viewer can read.
 */
export function viewsFor(communityAdmin: boolean, donationAdmin: boolean): readonly AdminView[] {
  if (communityAdmin) return ADMIN_VIEWS;
  return donationAdmin ? OWN_DATA_VIEWS : [];
}

/** `view` if the viewer may open it, else the first view they may open (`view` when there is none). */
export function openView(view: AdminView, allowed: readonly AdminView[]): AdminView {
  return allowed.length === 0 || allowed.includes(view) ? view : allowed[0];
}
