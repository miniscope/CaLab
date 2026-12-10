// Fixture mode: the Storage page on a fake backend, to click through before
// the `share` function is deployed. True only in a Vite dev server
// (`import.meta.env.DEV` is the literal `false` in a production build, so the
// branches guarded by FIXTURE_MODE and the dynamic import of the fixture are
// removed by the bundler) AND when the page URL carries `?fixture=1`.

export function fixtureRequested(isDev: boolean, search: string): boolean {
  if (!isDev) return false;
  return new URLSearchParams(search).get('fixture') === '1';
}

export const FIXTURE_MODE: boolean =
  import.meta.env.DEV && typeof location !== 'undefined'
    ? fixtureRequested(import.meta.env.DEV, location.search)
    : false;
