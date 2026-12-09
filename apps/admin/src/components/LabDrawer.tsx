// Detail drawer for one lab: its limit (edit, or back to the default) and its
// members (add by email, remove). Every write goes through the `share` edge
// function, which allows it for an admin.

import { type JSX, For, Show, createSignal } from 'solid-js';
import {
  type Lab,
  type LabMember,
  type LabRole,
  addLabMember,
  removeLabMember,
  setLabLimit,
} from '@calab/community';
import { Drawer } from '@calab/ui';
import { formatBytes } from '../lib/donations.ts';
import {
  BYTES_PER_GB,
  DEFAULT_LAB_LIMIT_BYTES,
  labLimit,
  parseLimitGb,
  percent,
} from '../lib/shares.ts';

interface Props {
  lab: Lab;
  members: LabMember[];
  /** Bytes the lab's shares hold. */
  used: number;
  onClose: () => void;
  /** Called after a write so the list reloads. */
  onChanged: () => void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const orDash = (v: unknown) => (v === null || v === undefined || v === '' ? '-' : String(v));

function LimitPanel(props: { lab: Lab; used: number; onChanged: () => void }): JSX.Element {
  // Seeded from the row in GB; the admin owns the edit until saved.
  const [text, setText] = createSignal(
    // eslint-disable-next-line solid/reactivity
    String(+(labLimit(props.lab) / BYTES_PER_GB).toFixed(3)),
  );
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const save = async (limit: number | null) => {
    setBusy(true);
    setError(null);
    try {
      await setLabLimit(props.lab.id, limit);
      props.onChanged();
    } catch (e) {
      setError(`Could not change the limit: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const onSave = () => {
    const bytes = parseLimitGb(text());
    if (bytes === null) {
      setError('Enter the limit as a positive number of GB.');
      return;
    }
    void save(bytes);
  };

  return (
    <section class="donation-section">
      <h4>Limit</h4>
      <p class="note">
        {formatBytes(props.used)} used of {formatBytes(labLimit(props.lab))} (
        {percent(props.used, labLimit(props.lab))}),{' '}
        {props.lab.limit_bytes === null
          ? 'the default limit'
          : `own limit (default ${formatBytes(DEFAULT_LAB_LIMIT_BYTES)})`}
        .
      </p>
      <label class="donation-field">
        <span>Limit in GB</span>
        <input
          type="text"
          inputMode="decimal"
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
        />
      </label>
      <div class="donation-actions">
        <button class="btn-primary btn-small" disabled={busy()} onClick={onSave}>
          Save limit
        </button>
        <button
          class="btn-secondary btn-small"
          disabled={busy() || props.lab.limit_bytes === null}
          onClick={() => void save(null)}
        >
          Use default
        </button>
      </div>
      <Show when={error()}>
        <div class="banner banner--error" role="alert">
          {error()}
        </div>
      </Show>
    </section>
  );
}

function MembersPanel(props: {
  lab: Lab;
  members: LabMember[];
  onChanged: () => void;
}): JSX.Element {
  const [email, setEmail] = createSignal('');
  const [role, setRole] = createSignal<LabRole>('member');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const add = async () => {
    const addr = email().trim();
    if (!addr) return;
    setBusy(true);
    setError(null);
    try {
      await addLabMember(props.lab.id, addr, role());
      setEmail('');
      props.onChanged();
    } catch (e) {
      setError(`Could not add ${addr}: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (m: LabMember) => {
    if (!confirm(`Remove ${m.email} from ${props.lab.name}? They lose access to its shares.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await removeLabMember(props.lab.id, m.user_id);
      props.onChanged();
    } catch (e) {
      setError(`Could not remove ${m.email}: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="donation-section">
      <h4>Members ({props.members.length})</h4>
      <ul class="share-files">
        <For each={props.members} fallback={<li class="note">No members.</li>}>
          {(m) => (
            <li>
              {m.email || m.user_id} <span class="note">{m.role}</span>
              <span class="share-files__btns">
                <button
                  class="btn-secondary btn-small"
                  disabled={busy()}
                  onClick={() => void remove(m)}
                >
                  Remove
                </button>
              </span>
            </li>
          )}
        </For>
      </ul>
      <div class="donation-actions">
        <label class="donation-field">
          <span>Add by email (they must have signed in once)</span>
          <input
            type="email"
            value={email()}
            onInput={(e) => setEmail(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void add();
            }}
          />
        </label>
        <label class="donation-field">
          <span>Role</span>
          <select value={role()} onChange={(e) => setRole(e.currentTarget.value as LabRole)}>
            <option value="member">member</option>
            <option value="manager">manager</option>
          </select>
        </label>
        <button
          class="btn-primary btn-small"
          disabled={busy() || !email().trim()}
          onClick={() => void add()}
        >
          Add
        </button>
      </div>
      <Show when={error()}>
        <div class="banner banner--error" role="alert">
          {error()}
        </div>
      </Show>
    </section>
  );
}

export function LabDrawer(props: Props): JSX.Element {
  return (
    <Drawer title={`Lab ${props.lab.name}`} onClose={() => props.onClose()}>
      <dl class="coldocs">
        <dt>ID</dt>
        <dd>{props.lab.id}</dd>
        <dt>PI</dt>
        <dd>{orDash(props.lab.pi)}</dd>
        <dt>Institution</dt>
        <dd>{orDash(props.lab.institution)}</dd>
        <dt>Created</dt>
        <dd>{props.lab.created_at.slice(0, 19).replace('T', ' ')}</dd>
        <dt>Created by</dt>
        <dd>{props.lab.created_by}</dd>
      </dl>
      <LimitPanel lab={props.lab} used={props.used} onChanged={() => props.onChanged()} />
      <MembersPanel lab={props.lab} members={props.members} onChanged={() => props.onChanged()} />
    </Drawer>
  );
}
