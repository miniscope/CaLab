# CaLab Data: sharing and storage

Status (2026-12-08): design, not built. Replaces "donations" and the DANDI
route of [data-donation.md](../../../apps/cala/docs/data-donation.md) (Part A)
and [open-from-dandi.md](../../../apps/cala/docs/open-from-dandi.md) (Part B).

## Summary

One private data service for all CaLab apps: a **Storage** tab at
`calab.miniscope.org/storage`, visible to anyone. Any signed-in user can
**share** data with the CaLab team: raw calcium imaging, behavior annotations
(for CaBaNA), traces and results. Every login has its own 500 GB of storage;
a share is seen only by its uploader and the CaLab team. There are no labs or
shared spaces.

Nothing is public. Files live in Cloudflare R2 (account "CaLab", bucket
`calab-shared-datasets`) and stay there; after our manual review each share is
also backed up to solaris. "Donation" is renamed "share" everywhere; the DANDI
route goes away completely.

## Decisions

| Topic            | Decision                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| Name             | "Share data" / "share", never "donate" / "donation".                                                   |
| Public data      | None. No DANDI, no public view, no browse page.                                                        |
| Storage tab      | Visible to anyone; uploading needs sign-in.                                                            |
| Who sees a share | Its uploader and the CaLab team (admin role). Nobody else.                                             |
| Where files live | R2 is the primary copy (kept, not transit). solaris holds a reviewed backup.                           |
| Apps             | App-agnostic. The Storage form asks what is shared (data-type sections), not an app: `app = general`.  |
| Credit           | Required on every share: your name and your lab (credit text only; the edge function requires both).   |
| Consent and use  | Two required boxes (authorized to share; animal protocol). Data is used only inside the CaLab team.    |
| Benchmark use    | No opt-in box: the use disclaimer above the button covers it, so the forms send `benchmark_ok = true`. |
| Bucket usage     | Admin information (admin Shares view). Users see it only as "nearly full" (under 10 % free, or none).  |
| Review           | Every share is reviewed by the CaLab team before backup, with the existing notification email.         |
| Billing          | Separate Cloudflare account "CaLab"; Daniel is Super Administrator and holds the card.                 |

## Users and access

- **Anyone**: sees the Storage tab, what it is for, the limits and the terms.
- **Signed-in user** (Supabase magic link, as today): has one 500 GB storage
  of their own; shares data and sees their own shares. Once uploaded, files
  can only be deleted, not downloaded (CaLab hosts no files), and only by the
  CaLab team on request; the user can cancel an unfinished upload. Nobody
  else but the CaLab team sees them. There are no labs or shared spaces.
- **CaLab team**: `app_metadata.role = 'admin'` (as today); sees and reviews
  everything.

## Shares

A **share** is one upload: one session's files that belong together, e.g. a
miniscope recording with its timestamps and the matching DeepLabCut file.

| Field            | Notes                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `app`            | `general` from the Storage page, `cala` from cala's panel (server accepts the old list)             |
| `kinds`          | one or more of `raw-imaging`, `behavior`, `traces`, `results`, `other`                              |
| `title`, `notes` | free text                                                                                           |
| `meta`           | the checked sections (`data_types`) and their fields, see below; at most 16 kB                      |
| `files`          | `[{name, bytes, sha256, kind}]`                                                                     |
| `benchmark_ok`   | kept in the table; always true from the forms (covered by the use disclaimer)                       |
| consent          | `rights_attested` (authorized + agrees to the sharing terms) and `protocol_attested`, both required |
| credit           | `credit_name` and `credit_lab`, required (trimmed, non-empty; 120 / 200 characters)                 |
| `terms_version`  | version of the sharing terms agreed to (`2026-12-v1`); `create` refuses any other                   |
| `status`         | see below                                                                                           |

The Storage form's **What are you sharing?** first lists what CaLab wants most
(raw imaging as recorded with timestamps; annotated behavior with the task
details; analyzed data with the tool and settings), then three checkable
sections, at least one required. Each allows its file kinds (`other` goes with
any) and reveals its own `meta` fields:

- **Raw imaging** (`raw-imaging`): required `fps` (number > 0), `indicator`,
  `species`, `brain_region`, `scope` (the same set as cala's in-app share);
  optional `pixel_size_um`, `depth_um` (numbers), `preparation`,
  `expression`, `led_power`, `gain`. A dropped Miniscope `metaData.json`
  fills in the frame rate (`frameRate`, e.g. `"30FPS"`) unless one is typed.
- **Behavior** (`behavior`): `task`, `annotation_tool`, `task_details`.
- **Analyzed data** (`traces`, `results`): `analysis_tool`,
  `analysis_settings`, `deconvolved` (yes/no) and `deconvolution_method`.

Right above the submit button both forms say: the data is used only inside the
CaLab team to develop and test the CaLab tools and is never published or
shared outside CaLab. The button stays disabled until credit is filled and
both boxes are ticked.

Accepted files, by extension, checked by the edge function:

- `raw-imaging`: `.avi`, `.tif`/`.tiff`, `.mkv`, `.calaraw.gz` (cala's in-app
  share path), `timeStamps.csv`, `metaData.json`
- `behavior`: DeepLabCut `.csv`/`.h5`, BORIS `.csv`/`.tsv`/`.boris`,
  Keypoint-MoSeq `.h5`/`.csv`, behavior video `.mp4`/`.avi`
- `traces` and `results`: `.npz`, `.npy`, `.h5`, `.nwb`, `.csv`, `.json`,
  `.zip` (CaBaNA `results.zip`, CaLab exports)
- `other`: `.txt`, `.md`, `.pdf`, `.yaml`

Nothing is executed or decoded on the server. solaris stores files read-only
and checks only size and SHA-256.

Status:

```text
uploading → uploaded (awaiting review) → approved → backed_up
                                       ↘ rejected (files deleted)
uploading → deleted (the uploader cancels; files deleted in R2)
any status → deleted (admin, also on request; files deleted in R2 and on solaris)
```

## Sharing terms

"CaLab Data Sharing Terms (v1)", version `2026-12-v1`. The text lives once in
`@calab/community` (`SHARE_TERMS`, `SHARE_TERMS_VERSION`); the Storage page
shows it in full in its Terms section, and both share forms link to it from
the consent block, whose first box reads "I am authorized to share this data
and agree to the CaLab Data Sharing Terms (v1)". Each share records
`terms_version`; the edge function holds the same constant and refuses a
`create` with another version ("please reload: the sharing terms changed").
The admin drawer and the notification email show it. Points: you keep
ownership, CaLab uses the data internally to develop and test its tools; the
data is never published or shared outside CaLab without permission; you and your lab are credited in every resulting
paper and release; on request, the CaLab team deletes your data from CaLab
storage and our backup; you confirm you may
share the data and the animal work was approved. No public contact link
(deletion and data requests must not be public); a contact email is added
later. A new version bumps both constants.

## Limits

| Limit                            | Default                                    | Set by                            |
| -------------------------------- | ------------------------------------------ | --------------------------------- |
| Per share                        | 500 GB (= per user)                        | env `SHARE_MAX_BYTES`             |
| Shares awaiting review, per user | 3                                          | env `SHARE_MAX_OPEN_PER_USER`     |
| Per user (all their shares)      | 500 GB                                     | env `SHARE_USER_LIMIT_BYTES`      |
| Whole bucket                     | 3 TB (about 6 full users)                  | env `SHARE_GLOBAL_CAP_BYTES`      |
| Unfinished upload                | removed after 48 h idle                    | env `SHARE_STALE_HOURS`           |
| Upload deadline                  | removed 7 days after create, active or not | env `SHARE_UPLOAD_DEADLINE_HOURS` |
| New shares per user              | 10 in 24 h (deleted ones count)            | env `SHARE_MAX_CREATES_PER_DAY`   |

Users see "Your storage: X of 500 GB" and "Shares awaiting review: n of 3".

Limits are checked before any upload URL is signed, and each signed URL fixes
its content length, so a client cannot upload more than it declared. A
Cloudflare budget alert covers the rest (R2 has no hard spend limit). The
bucket limit is what stops someone from creating many logins to get more space.

## Upload and download

- Browser → R2 directly with presigned URLs from the edge function; Supabase
  never carries file bytes (as today).
- Every file is a **multipart upload** (R2 limits a single PUT to 5 GB; a
  small file is one part, an empty one is written by the edge function): the
  edge function creates the upload, signs each part (fixed 64 MB parts,
  content length signed, URLs valid 15 minutes and re-signed by the client),
  and completes it. Uploads resume after a reload from the parts already
  stored.
- The browser computes SHA-256 per file while reading it; solaris re-checks it.
- Downloads: admins (review) and the solaris backup only; uploaders cannot
  download (no file hosting). The presigned GET is valid for 1 hour and
  served as `attachment` / `application/octet-stream`. R2 egress is free.
- Objects go under `shares/<share_id>/<file>`. The status lives in the row,
  not in the key, so approval no longer copies objects (`pending/` →
  `approved/` goes away). The `pending/` lifecycle rule stays until the old
  flow is gone; the default rule keeps aborting unfinished multipart uploads.

## Review and backup

1. Upload finishes → `uploaded`, notification email (as today, now naming the
   uploader email with the contact flag, the app (or for Storage-page shares
   the task and analysis tool), data types, size and terms version).
2. Admin panel → **Shares** (replaces Donations): file list, metadata, preview
   where the admin panel can decode it (cala raw chunks; CSV head for behavior
   files), approve or reject.
3. solaris pulls `approved` shares hourly (outbound only, existing
   `calab-ingest` timer), verifies SHA-256, stores them read-only under
   `/mnt/data_1/mbrosch/calab_data/<user_id>/<share_id>/`, then marks them
   `backed_up`. Unlike today, the R2 copy is **not** deleted.
4. Deletions: the ingest job also lists `deleted` shares and removes its copy,
   then confirms.

solaris keeps holding only the ingest token: no R2 keys, no Supabase service
key.

## Pages

- **`apps/storage`** (new Solid app, served at `/storage/`, linked from the
  landing page and each app's header): what sharing is, limits and terms;
  sign in; "My shares" with "Your storage: X of 500 GB" and "Shares awaiting
  review: n of 3"; share table (title, what was shared: kinds plus task /
  tool, size, status, date); upload form (what is shared, drag in
  files, kinds within the checked sections, credit, consent); cancel an
  unfinished upload (no download; finished shares are deleted by the CaLab
  team on request).
- **cala**: the Donate panel becomes **Share data** (in-app decode to
  CALARAW, as today), without the public/CaLab-only choice and the DANDI
  subject fields; it creates a share with `app = cala`.
- **CaBaNA**: the app is still a placeholder, so its data comes in through the
  Storage page (`app = general`, Behavior and Analyzed data sections). An
  in-app button follows when CaBaNA ships.
- **Admin panel**: Shares view (replaces Donations), with total usage of the
  3 TB bucket and each uploader's usage of their 500 GB.

## Admin access for Daniel

- In the "Cala" Supabase project (the one holding shares): Daniel signs in
  once from the Storage page or cala, then Authentication → Users → his user →
  App Metadata `{"role": "admin"}`; he signs out and in again. Same in the main
  project if he should see the other admin tabs.
- Add his address to `DONATION_NOTIFY_EMAILS` (renamed
  `SHARE_NOTIFY_EMAILS`) for the review emails.
- The admin panel is not deployed; today it runs only locally on port 5173 or 5174. Deploying it at `/admin/` is safe (every read and action is checked by
  RLS and the edge function, not by the page) and saves Daniel a local
  checkout.

## Database (Supabase project "Cala")

New migration `022_calab_shares.sql`:

- `shares (...)` as above; existing `cala_donations` rows are copied in as
  `app = cala, kinds = {raw-imaging}`, then `cala_donations` is dropped in a
  later migration.
- RLS: read own rows; admin reads all. All writes go
  through the edge function (service role), as today.
- Drops from 021: `sharing`, the DANDI subject fields, `dandi_path`,
  `published_at`, the `published` status and the `cala_donations_public` view.

Edge function: `donation` becomes `share`, with the same auth and limit logic,
plus multipart and download actions. `ingest_published` is removed.
Env names move from `DONATION_*` to `SHARE_*`.

## Removing the DANDI route

- `packages/community/src/dandi.ts` and its tests; DANDI exports in
  `packages/community/src/index.ts`; `VITE_DONATION_DANDISET` /
  `VITE_DONATION_DANDI_INSTANCE` in `env.d.ts`, `.env.example` and
  `deploy.yml`.
- `apps/cala/src/components/BrowseDonations.tsx`, `lib/browse-donations.ts` and
  tests; the sharing radio and subject fields in `DonatePanel.tsx` and
  `donation-form.ts`.
- `ingest_published` and the sharing checks in
  `supabase/functions/donation/index.ts`; the public view.
- `python/scripts/donation_to_nwb.py` and its tests; the DANDI key in
  `~/calab-ingest/ingest.env` on solaris.
- Docs: `apps/cala/docs/open-from-dandi.md`, the DANDI parts of
  `data-donation.md`, README and USER_GUIDE mentions.

## Cost

R2 Standard: $0.015 per GB-month now, $0.0185 after 15 March 2027. At the
3 TB limit ≈ $45–56 per month when full. Egress is free; operations
are negligible at this scale. solaris disk is the other long-term cost.

## Security

| Risk                    | Mitigation                                                                                                                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open, unlimited uploads | Sign-in required; limits per share, user and bucket checked before signing; signed lengths.                                                                                                                                                        |
| Parallel creates        | `share_create` (023) checks every limit and inserts under one advisory lock.                                                                                                                                                                       |
| Create/delete loops     | At most 10 new shares per user in 24 h (deleted ones count); admin list hides deleted rows.                                                                                                                                                        |
| URLs outliving a delete | Multipart only: no URL stores an object without `upload_complete`; delete, reject and the stale sweep abort the uploads; part URLs live 15 min; a follow-up purge on `ingest_list` repeats the cleanup after every URL expired (`objects_purged`). |
| Quota squatting         | An upload still unfinished 7 days after create is deleted, however active.                                                                                                                                                                         |
| File hosting            | Uploaders cannot download; admin / backup GETs are `attachment`, `application/octet-stream` (no inline HTML).                                                                                                                                      |
| Seeing others' data     | RLS: uploader or admin only; downloads by admins only.                                                                                                                                                                                             |
| Oversized requests      | Body capped at 4 MiB (Content-Length and counted bytes); control characters stripped from text fields.                                                                                                                                             |
| Leaked keys             | R2 keys only in Supabase secrets; token limited to one bucket; solaris has no R2 keys.                                                                                                                                                             |
| Malicious files         | Extension allow-list; nothing parsed server-side; solaris stores read-only, checks hashes.                                                                                                                                                         |
| Runaway cost            | Bucket limit, per-user limits, Cloudflare budget alert.                                                                                                                                                                                            |
| Lost data               | Two copies after review (R2 and solaris).                                                                                                                                                                                                          |

## Build order

1. **Remove the DANDI route** (one PR): cala shares go to the CaLab team
   exactly as today.
2. **Rename donation → share** in UI, code, env and docs, and raise the limits
   (500 GB per share and per user, 3 awaiting review, 3 TB bucket).
3. **Shares in the database + `share` edge function** with multipart
   upload; cala's Share data moves onto it.
4. **`apps/storage`** page and the admin Shares view; deploy the
   admin panel.
5. **solaris backup** keeps the R2 copy, verifies hashes, handles deletes.
6. **CaBaNA** in-app upload, once the app ships.

## Open questions

- What happens to a user's data when their account is deleted or they stop
  using CaLab: kept on solaris, deleted in R2?
