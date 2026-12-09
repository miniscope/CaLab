# Storage

The CaLab Storage page (`/CaLab/Storage/`): signed-in users share data with
the CaLab team, privately (500 GB per account; only the uploader and the CaLab
team see a share). Design:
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

- `src/App.tsx`: sign-in link return, header, signed-out page or the signed-in view.
- `src/lib/api.ts`: every backend call in one object (fixture mode swaps it).
- `src/lib/staged.ts`: picked and dropped files, names, kinds, validation and limits.
- `src/lib/upload-job.ts`: hash → create → upload (pause, resume, resume after reload) → finish.
- `src/lib/storage-store.ts`: the user's limits, usage and shares.
- `src/components/`: signed-out intro, usage bar, shares table, new-share form.
