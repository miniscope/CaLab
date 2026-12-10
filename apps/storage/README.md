# Storage

The CaLab Storage page (`/CaLab/Storage/`): signed-in users share data with
the CaLab team, privately (500 GB per account, 25 GB until the team has
approved the account's first share; only the uploader and the CaLab team see a
share). Design:
`docs/superpowers/specs/2026-12-08-calab-data-storage-design.md`; backend: the
`share` edge function through `@calab/community` (`share-service.ts`,
`share-upload.ts`, `share-hash.ts`).

```sh
npm run dev storage            # needs the sharing Supabase project in .env
npm test -w apps/storage
```

Fixture mode (dev server only, never in a build): open
`http://localhost:5173/?fixture=1` (`npm run dev storage -- --port 5173`) for a fake signed-in user,
shares in every status and a simulated upload. Add `&reset=1` to start from
the seed data again.

The deployed `share` function does not accept calls from localhost (its allowed
origins are the deployed sites), so a dev server without `?fixture=1` cannot
create or list shares. To work against a real backend, serve the function
locally with `SHARE_EXTRA_ORIGINS=http://localhost:5173` (see
`supabase/README.md`).

- `src/App.tsx`: sign-in link return (its outcome, or the prompt of a link this browser did
  not ask for), header, signed-out page or the signed-in view.
- `src/lib/api.ts`: every backend call in one object (fixture mode swaps it).
- `src/lib/staged.ts`: picked and dropped files, names, kinds, validation and limits.
- `src/lib/upload-job.ts`: hash → create → upload (pause, resume, resume after reload) → finish.
- `src/lib/storage-store.ts`: the user's limits, usage and shares.
- `src/components/`: signed-out intro, usage bar, shares table, new-share form.
