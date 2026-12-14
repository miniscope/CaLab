import type { JSX } from 'solid-js';
import { For } from 'solid-js';
import { activeView, allowedViews, setActiveView } from '../lib/admin-store.ts';
import type { AdminView } from '../lib/types.ts';

const TABS: { id: AdminView; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'cala', label: 'Cala' },
  { id: 'users', label: 'Users' },
  { id: 'geography', label: 'Geography' },
  { id: 'usage', label: 'Usage' },
  { id: 'submissions', label: 'Submissions' },
  { id: 'shares', label: 'Shares' },
  { id: 'donations', label: 'Legacy donations' },
  { id: 'export', label: 'Export' },
];

export function NavBar(): JSX.Element {
  return (
    <nav class="admin-nav" aria-label="Sections">
      <For each={TABS.filter((tab) => allowedViews().includes(tab.id))}>
        {(tab) => (
          <button
            class={`admin-nav__tab${activeView() === tab.id ? ' admin-nav__tab--active' : ''}`}
            aria-current={activeView() === tab.id ? 'page' : undefined}
            onClick={() => setActiveView(tab.id)}
          >
            {tab.label}
          </button>
        )}
      </For>
    </nav>
  );
}
