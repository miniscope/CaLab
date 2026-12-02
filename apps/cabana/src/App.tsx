import type { Component } from 'solid-js';
import './lib/cabana-app.ts';
import { ConfirmHost, ToastHost } from '@calab/ui';
import { Shell } from './components/Shell.tsx';

/**
 * CaBaNA: Getting started, then the project's sessions and the four steps of one session; the
 * page's toasts and confirmations open over it.
 */
const App: Component = () => (
  <>
    <Shell />
    <ToastHost />
    <ConfirmHost />
  </>
);

export default App;
