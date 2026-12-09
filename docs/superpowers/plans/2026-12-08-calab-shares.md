# CaLab shares: implementation plan (target v2.26.0)

Design: [2026-12-08-calab-data-storage-design.md](../specs/2026-12-08-calab-data-storage-design.md).
Prerequisite: `refactor/remove-dandi-route` merged (no DANDI, every donation CaLab only).

Everything lands on one branch, `feature/calab-shares`, from `main`. The
existing `donation` function, `cala_donations` table and `ingest_donations.py`
stay untouched in this release, so rows already in flight finish their way
and v2.25 pages still work; they are removed in a later cleanup.

## Work packages

| #   | Package                                 | Depends on    | Files (owned)                                                                                                           |
| --- | --------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| A   | Database + `share` edge function        | —             | `supabase/migrations/022_calab_shares.sql`, `supabase/functions/share/**`, `supabase/tests/rls/*`, `supabase/README.md` |
| B   | Client library                          | contract only | `packages/community/src/share-*.ts`, its tests, exports in `packages/community/src/index.ts`                            |
| C   | `apps/storage` (Storage page)           | B             | `apps/storage/**`, landing link                                                                                         |
| D   | cala Share data panel                   | B             | `apps/cala/src/components/DonatePanel.tsx` → `SharePanel.tsx`, `apps/cala/src/lib/donation-*.ts` → `share-*.ts`         |
| E   | Admin Shares + Labs views, admin deploy | B             | `apps/admin/**`, `.github/workflows/deploy.yml` (admin build)                                                           |
| F   | solaris backup job                      | contract only | `python/scripts/backup_shares.py`, `python/tests/test_backup_shares.py`                                                 |

A, B and F can start together from the contract below; C, D, E after B.

## Limits (edge function env, defaults)

| Env                                                                             | Default                                                     |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `SHARE_MAX_BYTES`                                                               | 500 GiB                                                     |
| `SHARE_LAB_LIMIT_BYTES`                                                         | 500 GiB (per lab, admin can override in `labs.limit_bytes`) |
| `SHARE_MAX_OPEN_PER_USER`                                                       | 3 (status `uploading` or `uploaded`)                        |
| `SHARE_GLOBAL_CAP_BYTES`                                                        | 3 TiB                                                       |
| `SHARE_STALE_HOURS`                                                             | 48 (unfinished `uploading` → `deleted`, multiparts aborted) |
| `SHARE_NOTIFY_EMAILS`, `SHARE_NOTIFY_FROM`, `SHARE_ADMIN_URL`, `RESEND_API_KEY` | as the donation function                                    |
| `R2_*`, `INGEST_TOKEN`, `SHARE_EXTRA_ORIGINS`                                   | as the donation function (same bucket)                      |

Bytes counted against a lab, the user's open count and the bucket: every share
not `rejected` or `deleted`, by `declared_bytes`. A personal share
(`lab_id` null) counts against a per-user personal limit equal to the lab
limit.

## Database: `022_calab_shares.sql` (donation project "Cala")

```sql
labs (id uuid pk, name text 1..120, pi text ≤120, institution text ≤200,
      limit_bytes bigint null,           -- null = SHARE_LAB_LIMIT_BYTES
      created_by uuid, created_at timestamptz)
lab_members (lab_id uuid fk, user_id uuid, email text, role text check in ('member','manager'),
             added_at timestamptz, primary key (lab_id, user_id))
shares (id uuid pk, user_id uuid, uploader_email text ≤320, lab_id uuid null fk,
        app text check in ('cala','cabana','cadecon','catune','general'),
        kinds text[] check subset of ('raw-imaging','behavior','traces','results','other') and nonempty,
        title text 1..200, notes text ≤4000,
        meta jsonb ≤ 16 kB,                 -- biology/optics fields, app-specific extras
        files jsonb,                        -- [{name, bytes, sha256, kind}]
        declared_bytes bigint, benchmark_ok bool,
        rights_attested bool true, protocol_attested bool true,
        credit_name text ≤120, credit_lab text ≤200, contact_ok bool,
        status text check in ('uploading','uploaded','approved','rejected','backed_up','deleted'),
        review_note text, backup_removed bool default false,
        created_at, updated_at, uploaded_at, reviewed_at, backed_up_at, deleted_at)
```

- RLS on all three; no insert/update/delete grants to `anon`/`authenticated`
  (the edge function writes with the service role).
- `shares` select: `user_id = auth.uid()` or lab member of `lab_id` or admin.
- `labs` select: member or admin. `lab_members` select: co-members or admin.
- `user_id_by_email(text)`: security definer, `execute` only for
  `service_role`.
- `share_usage(lab_id uuid)` / `share_usage_user(uuid)` / `share_usage_total()`
  helpers for the limit checks (service role).

## Edge function `share`: contract

POST JSON `{action, ...}`. User actions need a real (non-anonymous) sign-in
JWT; ingest actions need header `x-ingest-token`. Errors: HTTP 4xx with
`{error: "<message for the user>"}`.

Object keys: `shares/<share_id>/<file name>`. File names: 1..200 chars,
`[A-Za-z0-9._ -]`, no leading dot, unique within a share. Extension
allow-list per kind as in the design.

Uploads: a file ≤ 100 MiB is one presigned PUT (content-length signed);
larger files use multipart with **64 MiB parts** (last part smaller), every
part URL content-length signed. Presigned URLs live 1 hour.

| Action                | Who                          | Request                                                                                                                                                                      | Response                                                                                                                                                  |
| --------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `limits`              | user                         | `{}`                                                                                                                                                                         | `{max_share_bytes, open_max, open_used, personal: {limit, used}, labs: [{lab_id, limit, used}], global_free, lab_limit_default, global_cap, global_used}` |
| `lab_create`          | user                         | `{name, pi?, institution?}`                                                                                                                                                  | `{lab_id}` (caller becomes manager)                                                                                                                       |
| `lab_add_member`      | lab manager/admin            | `{lab_id, email, role?}`                                                                                                                                                     | `{user_id}`; 404 "no CaLab account for this email yet" if never signed in                                                                                 |
| `lab_remove_member`   | lab manager/admin            | `{lab_id, user_id}`                                                                                                                                                          | `{}`; refuses removing the last manager                                                                                                                   |
| `create`              | user                         | `{lab_id?, app, kinds, title, notes?, meta?, files: [{name, bytes, sha256, kind}], benchmark_ok, rights_attested, protocol_attested, credit_name?, credit_lab?, contact_ok}` | `{share_id}`; checks membership and all limits                                                                                                            |
| `upload_start`        | uploader                     | `{share_id, name}`                                                                                                                                                           | `{mode: 'single', request}` or `{mode: 'multipart', upload_id, part_size, n_parts, done: [{part, etag}]}` (`done` = parts already stored, for resume)     |
| `upload_parts`        | uploader                     | `{share_id, name, upload_id, parts: number[]}` (≤ 100 per call)                                                                                                              | `{requests: [{part, request}]}`                                                                                                                           |
| `upload_complete`     | uploader                     | `{share_id, name, upload_id, parts: [{part, etag}]}`                                                                                                                         | `{}`                                                                                                                                                      |
| `finish`              | uploader                     | `{share_id}`                                                                                                                                                                 | `{status: 'uploaded'}`; HEAD every file, size must match; sends the notification email                                                                    |
| `download_url`        | uploader, lab member, admin  | `{share_id, name}`                                                                                                                                                           | `{request}` (presigned GET); only for `uploaded`/`approved`/`backed_up`                                                                                   |
| `delete`              | uploader, lab manager, admin | `{share_id}`                                                                                                                                                                 | `{}`; aborts multiparts, deletes objects, status `deleted`                                                                                                |
| `review`              | admin                        | `{share_id, decision: 'approve'\|'reject', note?}`                                                                                                                           | `{}`; reject deletes objects                                                                                                                              |
| `set_lab_limit`       | admin                        | `{lab_id, limit_bytes \| null}`                                                                                                                                              | `{}`                                                                                                                                                      |
| `ingest_list`         | ingest                       | `{}`                                                                                                                                                                         | `{approved: [{id, lab_id, lab_name, user_id, files}], deleted: [{id, lab_id, user_id}]}` (deleted = `deleted` and not `backup_removed`)                   |
| `ingest_download_url` | ingest                       | `{share_id, name}`                                                                                                                                                           | `{request}`; only `approved`                                                                                                                              |
| `ingest_done`         | ingest                       | `{share_id}`                                                                                                                                                                 | `{}`; `approved` → `backed_up` (R2 copy kept)                                                                                                             |
| `ingest_removed`      | ingest                       | `{share_id}`                                                                                                                                                                 | `{}`; sets `backup_removed`                                                                                                                               |

`request` = `{url, method, headers, expires_in}`: send exactly as given.
Every user call also runs the stale sweep for that user (as the donation
function does).

Reads that need no action (lists) go straight to the tables through RLS:
`shares`, `labs`, `lab_members`.

## B: client library (`@calab/community`)

`share-service.ts`: typed wrappers for every action, `listShares()`,
`listLabs()`, `listLabMembers(lab_id)`, and `uploadShareFile(shareId, file:
Blob, onProgress, signal)` that runs `upload_start` → single PUT or multipart
(4 parts in flight, retry each part 4×, resume from `done`) →
`upload_complete`. `sha256File(blob, onProgress)`: incremental SHA-256
(streamed in 8 MiB slices; use `@noble/hashes` or `hash-wasm`, whichever is
lighter, never the whole file in memory). Reuses the donation sign-in
(`donation-auth.ts`, same Supabase project).

## C: `apps/storage`

`npm run new-app storage Storage --status beta` → `/CaLab/Storage/`.
Signed out: what sharing is, limits, terms, sign-in. Signed in: lab picker
(personal + labs), usage bars from `limits`, shares table (title, app, kinds,
size, status, uploaded by, date; download per file; delete), "New share" form
(drag in files or a folder, kind per file guessed from extension and editable,
app, title, notes, optional biology fields, credit, attestations,
`benchmark_ok`), progress with pause/resume across reload, lab page (create
lab, members, add by email, remove).

## D: cala

Donate panel → **Share data** panel: same in-app decode to CALARAW chunks,
then `create` with `app = 'cala'`, `kinds = ['raw-imaging']`, a lab picker,
and `uploadShareFile` per chunk. "Your donations" → "Your shares" (with a link
to the Storage page). All "donat*" wording in cala UI and docs → "shar*".

## E: admin

Shares view (replaces Donations; old Donations stays as "Legacy donations"
until `cala_donations` is empty): filters by status/app/lab, drawer with
files, metadata, CSV head preview for text files and the existing CALARAW
preview for `.calaraw.gz`, approve/reject with note. Labs view: labs, members,
usage, limit override. Deploy the admin build at `/CaLab/admin/`.

## F: solaris backup job

`backup_shares.py` (same style and safety as `ingest_donations.py`: outbound
only, token from `~/calab-ingest/ingest.env`, lock file, strict names,
read-only files). Each run: `ingest_list`; for each approved share download
every file to `.incoming`, verify size and SHA-256, move to
`/mnt/data_1/mbrosch/calab_data/<lab_id or personal-<user_id>>/<share_id>/`,
`chmod a-w`, call `ingest_done`; for each deleted share remove its folder and
call `ingest_removed`. Large files stream to disk in 8 MiB blocks. Run from
the same `calab-ingest` timer after `ingest_donations.py`.

## Release v2.26.0 (by the user)

1. Apply `022_calab_shares.sql` in the Cala project SQL editor.
2. `supabase functions deploy share --no-verify-jwt` and set the `SHARE_*`
   secrets (R2 and ingest secrets as for `donation`).
3. Copy `backup_shares.py` to solaris, add it to the `calab-ingest` service.
4. CHANGELOG entry, tag `v2.26.0` (deploys the apps, incl. Storage and admin).
5. Cloudflare budget alert ≈ $50; Daniel admin role in both Supabase projects.
