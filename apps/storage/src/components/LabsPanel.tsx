import { createResource, createSignal, For, Show, type JSX } from 'solid-js';
import { confirmAction, showToast } from '@calab/ui';
import type { Lab, LabMember, LabRole } from '@calab/community';
import { api } from '../lib/api.ts';
import { formatBytes } from '../lib/format.ts';
import type { StorageStore } from '../lib/storage-store.ts';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface LabsPanelProps {
  store: StorageStore;
  userId: string;
  isAdmin: boolean;
  /** Show one lab's shares. */
  onOpenLab: (labId: string) => void;
}

/** The Labs tab: the user's labs with their members, and a form to create a lab. */
export function LabsPanel(props: LabsPanelProps): JSX.Element {
  return (
    <div class="storage-labs" data-testid="labs">
      <p class="storage-muted">
        A lab shares data as a group: its members see and download the lab's shares, and the lab's
        manager can also delete them and add or remove members. Members are added by the manager, by
        email; there is no public list of labs and no way to join one by yourself. A colleague must
        sign in once on this page before you can add them.
      </p>
      <For
        each={props.store.labs()}
        fallback={<p data-testid="no-labs">You are not in a lab yet. Create one below.</p>}
      >
        {(lab) => (
          <LabCard
            lab={lab}
            store={props.store}
            userId={props.userId}
            isAdmin={props.isAdmin}
            onOpen={() => props.onOpenLab(lab.id)}
          />
        )}
      </For>
      <CreateLab store={props.store} />
    </div>
  );
}

function LabCard(props: {
  lab: Lab;
  store: StorageStore;
  userId: string;
  isAdmin: boolean;
  onOpen: () => void;
}): JSX.Element {
  const [members, { refetch }] = createResource(
    () => props.lab.id,
    (id) => api.listLabMembers(id),
  );
  const [email, setEmail] = createSignal('');
  const [role, setRole] = createSignal<LabRole>('member');
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const myRole = () => members()?.find((m) => m.user_id === props.userId)?.role ?? null;
  const canManage = () => props.isAdmin || myRole() === 'manager';
  const usage = () => props.store.usage(props.lab.id);

  async function add(e: Event): Promise<void> {
    e.preventDefault();
    const addr = email().trim();
    if (!addr) return;
    setError(null);
    setBusy(true);
    try {
      await api.addLabMember(props.lab.id, addr, role());
      setEmail('');
      setRole('member');
      showToast(`Added ${addr} to ${props.lab.name}.`);
      await refetch();
    } catch (err) {
      const status = (err as { status?: number | null }).status;
      setError(
        status === 404
          ? `${addr} has no CaLab account yet. Ask them to sign in once on this page, then add them again.`
          : errorText(err),
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove(m: LabMember): Promise<void> {
    const self = m.user_id === props.userId;
    const ok = await confirmAction({
      title: self ? 'Leave this lab?' : 'Remove member?',
      message: (
        <p>
          {self ? 'You' : m.email} will no longer see {props.lab.name}'s shares. Shares they
          uploaded stay with the lab.
        </p>
      ),
      confirmLabel: self ? 'Leave lab' : 'Remove',
    });
    if (!ok) return;
    setError(null);
    setBusy(true);
    try {
      await api.removeLabMember(props.lab.id, m.user_id);
      if (self) await props.store.refresh();
      else await refetch();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="storage-card" data-testid="lab-card">
      <div class="storage-card__head">
        <h3 class="storage-card__title">{props.lab.name}</h3>
        <button type="button" class="btn-secondary btn-small" onClick={() => props.onOpen()}>
          Show shares
        </button>
      </div>
      <p class="storage-muted">
        {[props.lab.pi && `PI ${props.lab.pi}`, props.lab.institution].filter(Boolean).join(', ')}
        <Show when={usage()}>
          {(u) => (
            <>
              {props.lab.pi || props.lab.institution ? ' · ' : ''}
              {formatBytes(u().used)} of {formatBytes(u().limit)} used
            </>
          )}
        </Show>
      </p>
      <Show when={!members.loading} fallback={<p class="storage-muted">Loading members…</p>}>
        <Show when={members.error}>
          <p class="storage-error">{errorText(members.error)}</p>
        </Show>
        <ul class="storage-members" data-testid="members">
          <For each={members() ?? []}>
            {(m) => (
              <li class="storage-members__item" data-testid="member">
                <span>
                  {m.email}
                  {m.user_id === props.userId ? ' (you)' : ''}
                </span>
                <span class="storage-muted">{m.role}</span>
                <Show when={canManage()}>
                  <button
                    type="button"
                    class="btn-secondary btn-small"
                    disabled={busy()}
                    aria-label={`Remove ${m.email}`}
                    onClick={() => void remove(m)}
                  >
                    {m.user_id === props.userId ? 'Leave' : 'Remove'}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={canManage()}>
        <form class="storage-inline-form" onSubmit={(e) => void add(e)} data-testid="add-member">
          <input
            type="email"
            required
            placeholder="colleague@lab.edu"
            aria-label="Email of the colleague to add"
            value={email()}
            onInput={(e) => setEmail(e.currentTarget.value)}
          />
          <select
            aria-label="Role"
            value={role()}
            onChange={(e) => setRole(e.currentTarget.value as LabRole)}
          >
            <option value="member">member</option>
            <option value="manager">manager</option>
          </select>
          <button type="submit" class="btn-primary btn-small" disabled={busy()}>
            Add member
          </button>
        </form>
      </Show>
      <Show when={error()}>
        {(e) => (
          <p class="storage-error" role="alert" data-testid="lab-error">
            {e()}
          </p>
        )}
      </Show>
    </section>
  );
}

function CreateLab(props: { store: StorageStore }): JSX.Element {
  const [name, setName] = createSignal('');
  const [pi, setPi] = createSignal('');
  const [institution, setInstitution] = createSignal('');
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);

  async function create(e: Event): Promise<void> {
    e.preventDefault();
    if (!name().trim()) return;
    setError(null);
    setBusy(true);
    try {
      await api.createLab({
        name: name().trim(),
        pi: pi().trim() || null,
        institution: institution().trim() || null,
      });
      showToast(`Created ${name().trim()}. You are its manager.`);
      setName('');
      setPi('');
      setInstitution('');
      await Promise.all([props.store.loadLabs(), props.store.loadLimits()]);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="storage-card" data-testid="create-lab">
      <h3 class="storage-card__title">Create a lab</h3>
      <form class="storage-form" onSubmit={(e) => void create(e)}>
        <label class="storage-field">
          <span class="storage-field__label">Lab name *</span>
          <input
            type="text"
            required
            maxLength={120}
            value={name()}
            data-testid="lab-name"
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </label>
        <label class="storage-field">
          <span class="storage-field__label">PI</span>
          <input
            type="text"
            maxLength={120}
            value={pi()}
            onInput={(e) => setPi(e.currentTarget.value)}
          />
        </label>
        <label class="storage-field">
          <span class="storage-field__label">Institution</span>
          <input
            type="text"
            maxLength={200}
            value={institution()}
            onInput={(e) => setInstitution(e.currentTarget.value)}
          />
        </label>
        <Show when={error()}>
          {(e) => (
            <p class="storage-error" role="alert">
              {e()}
            </p>
          )}
        </Show>
        <div class="storage-actions">
          <button type="submit" class="btn-primary" disabled={busy()}>
            Create lab
          </button>
        </div>
      </form>
    </section>
  );
}
