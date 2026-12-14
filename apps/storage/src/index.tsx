import { render } from 'solid-js/web';
import { initCommunityStore, initDonationAuth, initSession } from '@calab/community';
import App from './App.tsx';
import { FIXTURE_MODE } from './lib/fixture/flag.ts';
import '@calab/ui/styles/base.css';
import '@calab/ui/styles/app-global.css';
import '@calab/ui/styles/dialog.css';
import '@calab/ui/styles/toast.css';
import './styles/global.css';

function start(): void {
  render(() => <App />, document.getElementById('root')!);
}

if (FIXTURE_MODE) {
  // Dev only (`?fixture=1`): a fake signed-in user on an in-memory backend.
  void import('./lib/fixture/backend.ts').then((m) => {
    m.installFixtureBackend();
    start();
  });
} else {
  // Start the shared auth subscription, and the sharing sign-in (its own
  // Supabase project when configured) so a sign-in link is consumed at once.
  initCommunityStore();
  initDonationAuth();
  start();
  // Anonymous usage analytics; a no-op when Supabase is not configured.
  void initSession(__APP_ID__, import.meta.env.VITE_APP_VERSION || 'dev');
}
