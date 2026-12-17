# Supabase Database Setup

CaLab uses [Supabase](https://supabase.com/) for community parameter sharing,
usage analytics, and admin moderation.

## Table structure

Each CaLab app has its own submissions table (e.g., `catune_submissions`).
All tables share a common set of base columns defined in `000_base_template.sql`.

| Migration                                  | Purpose                                                                                                                                                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `000_base_template.sql`                    | **Template only** (not executed). Copy and extend for new apps.                                                                                                                                                                        |
| `001_catune_submissions.sql`               | CaTune submissions table with deconvolution-specific columns.                                                                                                                                                                          |
| `002_field_options.sql`                    | Shared canonical field options lookup table.                                                                                                                                                                                           |
| `003_analytics.sql`                        | Analytics tables (`analytics_sessions`, `analytics_events`) for usage tracking.                                                                                                                                                        |
| `004_admin_role.sql`                       | `is_admin()` helper function and admin moderation policies.                                                                                                                                                                            |
| `005`–`009`                                | CaDecon table, bridge data source, analytics hardening, and tighter constraints.                                                                                                                                                       |
| `010_restrict_submission_pii.sql`          | Locks submission reads to owner+admin; adds PII-free `*_public` browsing views.                                                                                                                                                        |
| `011_revoke_public_view_writes.sql`        | Makes the `*_public` views SELECT-only for `anon`/`authenticated` (no writes through the views).                                                                                                                                       |
| `012_block_anonymous_submissions.sql`      | Submission INSERT requires a real (non-anonymous) sign-in.                                                                                                                                                                             |
| `013_lock_analytics_writes.sql`            | Sessions created only by the edge function; clients may update only `ended_at`/`duration_seconds`; per-session event cap.                                                                                                              |
| `014_validate_submission_payloads.sql`     | Length/range/finite CHECKs on every submission column (added `NOT VALID`; validate after cleanup).                                                                                                                                     |
| `015_app_name_slug_check.sql`              | Validates `analytics_sessions.app_name` by slug shape instead of a fixed app list.                                                                                                                                                     |
| `016_cadecon_max_firing_rate.sql`          | CaDecon `max_firing_rate` NOT NULL (0 < x <= 10000, finite) replaces the dropped `upsample_factor`; public view recreated.                                                                                                             |
| `017_analytics_event_name_shape.sql`       | Validates `analytics_events.event_name` by shape (`^[a-z][a-z0-9_]{1,47}$`) instead of a fixed list.                                                                                                                                   |
| `018_analytics_admin_read_performance.sql` | **Optional.** Indexes and a cheaper admin RLS expression for the Admin app's keyset reads.                                                                                                                                             |
| `019_schema_fingerprint.sql`               | **Optional.** `schema_fingerprint()`: read-only, admin-only jsonb of booleans for the Admin "Schema status" panel.                                                                                                                     |
| `020_cala_donations.sql`                   | `cala_donations` for raw data donations: owner/admin read, writes only via the `donation` Edge Function.                                                                                                                               |
| `021_cala_donations_public.sql`            | **Sharing.** Columns of the removed DANDI route (sharing, subject fields, `published` status, view `cala_donations_public`); unused, every donation is CaLab only.                                                                     |
| `022_calab_shares.sql`                     | **Sharing.** `shares`: uploader / admin read, writes via the `share` Edge Function.                                                                                                                                                    |
| `023_share_hardening.sql`                  | **Sharing.** `shares.objects_purged` (follow-up purge) and `share_create()`: every create limit checked and the row inserted under one lock (service role only).                                                                       |
| `024_share_terms_v2.sql`                   | **Sharing.** `share_terms` holds the text of every version of the sharing terms (anyone reads, nobody writes); `shares.terms_accepted` is required from v2 on; `shares.terms_version` references `share_terms`.                        |
| `025_shares_revoke_anon.sql`               | **Sharing.** `anon` holds no privilege on `shares`: a read with the public anon key is refused outright, whatever the policies.                                                                                                        |
| `026_share_new_account_tier.sql`           | **Sharing.** `share_create` takes new-account limits: an account without an approved share gets a small storage, one open share, and a pool shared by all such accounts. Apply before deploying the `share` function that passes them. |
| `027_share_transfer.sql`                   | **Sharing.** R2 only holds a share until the lab server has it: `share_usage_total()` (the bucket cap) counts the shares not pulled yet. Apply before deploying the `share` function that pulls uploaded shares.                       |
| `028_insert_limits.sql`                    | **Community project.** Insert limits (see below): `analytics_sessions` shape CHECKs (`NOT VALID`), sessions per user per day, submissions per user, server-set `created_at` / `id`, exact event cap. Run `019` again afterwards.       |

## Applying migrations

1. Open your Supabase project dashboard.
2. Navigate to **SQL Editor**.
3. Run each numbered file in order (001 through the highest-numbered). Existing
   projects only need to run migrations they have not applied yet.
4. Run `supabase/seed/field_options_seed.sql` to populate the indicator, species, and brain region lookup values.

Sharing (migrations `020` to `027`, and the `donation` and `share` Edge
Functions) uses the same project as everything else. It can live in a project
of its own instead: apply `020` to `027` there (they need `public.is_admin()`,
defined in `004`), deploy the two functions there, and build the apps with
`VITE_DONATION_SUPABASE_URL` and `VITE_DONATION_SUPABASE_ANON_KEY` (repository
secrets `DONATION_SUPABASE_URL` and `DONATION_SUPABASE_ANON_KEY` for the
deployed site). Sharing then has its own accounts and its own sign-in.

> **Note:** migration `010` must be applied **before** deploying the app build
> that reads the `*_public` views, or community browsing will fail until the
> views exist.

## Checking what production has applied

Production migrations are applied **by hand** in the SQL editor and there is no
`supabase_migrations` table, so a skipped file is invisible until something breaks
(008 and 015 were once skipped, which broke Admin and rejected `cala` sessions).

The Admin app's Overview tab has a read-only **Schema status** panel. It calls
`public.schema_fingerprint()` (migration `019`, **the project owner must apply it by hand**, and
again after a migration that adds a key to it, such as `028`; until then the panel shows "unknown"
for what it does not report and the rest of the dashboard is unaffected). The function is
admin-only (`app_metadata.role = 'admin'`), `SECURITY DEFINER`, modifies nothing and returns only
booleans. Expected result on a fully migrated database: **every key below is `true`**. The same
keys are listed in `apps/admin/src/lib/fingerprint.ts`; keep the migration, that file and this
table in sync when a migration adds objects.

| Migration | Key                                 | True when present                                                   |
| --------- | ----------------------------------- | ------------------------------------------------------------------- |
| 003       | `003_analytics_tables`              | `analytics_sessions` and `analytics_events` exist                   |
| 004       | `004_is_admin_function`             | `is_admin()` exists                                                 |
| 006       | `006_cadecon_table`                 | `cadecon_submissions` exists                                        |
| 008       | `008_is_anonymous_column`           | `analytics_sessions.is_anonymous`                                   |
| 008       | `008_event_data_size_check`         | constraint `analytics_events_event_data_size_check`                 |
| 008       | `008_session_time_checks`           | `..._ended_at_order_check` and `..._duration_bounds_check`          |
| 008       | `008_permissive_policies_removed`   | the three "Anyone can ..." policies are gone                        |
| 008       | `008_events_insert_policy`          | policy "Users insert events for own sessions"                       |
| 009       | `009_catune_tau_bounds`             | `valid_tau_decay` carries the 0.01 lower bound                      |
| 010       | `010_public_views`                  | `catune_submissions_public`, `cadecon_submissions_public`           |
| 010       | `010_owner_read_policy`             | policy "Owner and admin read access" on `catune_submissions`        |
| 011       | `011_views_select_only`             | `anon` has no INSERT/UPDATE/DELETE on the `*_public` views          |
| 012       | `012_no_anonymous_submissions`      | submit policy checks `is_anonymous`                                 |
| 013       | `013_session_cap_trigger`           | trigger `analytics_events_session_cap`                              |
| 013       | `013_client_session_insert_removed` | policy "Users insert own sessions" is gone                          |
| 014       | `014_payload_checks`                | constraint `valid_indicator_len` on `catune_submissions`            |
| 015       | `015_app_name_slug_check`           | constraint `analytics_sessions_app_name_slug_check`                 |
| 016       | `016_cadecon_max_firing_rate`       | `max_firing_rate` present, `upsample_factor` gone                   |
| 017       | `017_event_name_shape_check`        | constraint `analytics_events_event_name_shape_check`                |
| 018       | `018_admin_read_indexes`            | `idx_sessions_created_at_id`, `idx_events_created_at_id` (optional) |
| 028       | `028_insert_limits`                 | the session shape CHECKs and the cap and `created_at` triggers      |

Without 019, run the same checks by hand in the SQL editor (read-only), for example for the
two that were skipped:

```sql
select
  exists(select 1 from information_schema.columns where table_schema='public'
         and table_name='analytics_sessions' and column_name='is_anonymous') as m008_is_anonymous,
  exists(select 1 from pg_constraint
         where conname='analytics_sessions_app_name_slug_check') as m015_app_name_slug;
```

The Admin app itself reads analytics tables with `select('*')` and never names a column an older
schema may lack, so a missing column degrades a metric to "n/a" instead of failing the page.

## Insert limits

Anyone can get an anonymous-auth token with the public anon key, and anyone with an email address
can sign in, so the database bounds what one identity can add (migrations `008`, `013`, `014`,
`028`). The caps are constants in the trigger functions of `028`; to change one, edit it and run
that function's `CREATE OR REPLACE` again.

| Table                                       | Limit                                                                                                                               |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `analytics_sessions`                        | 200 sessions per `user_id` in 24 hours (a browser profile or an account; one page load is one session); every role is bound.        |
| `analytics_sessions`                        | Text columns by shape, at most 64 characters (`referrer_domain` 253, `user_agent_family` 32); screen size 0 to 65535.               |
| `analytics_events`                          | 500 events per session, exact under parallel and multi-row inserts; `event_data` at most 4096 characters.                           |
| `catune_submissions`, `cadecon_submissions` | 500 rows per `user_id` per table, 50 of them created in the last 24 hours; every role is bound, admins too; a delete frees a place. |
| submissions, `analytics_events`             | `created_at` (and the submission `id`) set by the server for `anon` / `authenticated`; roles that bypass RLS keep what they give.   |

A refused submission reaches the user as "Submit failed: Daily submission limit reached: ..." or
"Submit failed: Submission limit reached: ...". A session over its cap is not recorded (the
`geo-session` function answers 429 and the app carries on without analytics).

The caps are per identity. Anonymous identities are free to make (Supabase Auth rate-limits
anonymous sign-ins per IP address), so the caps slow a flood down and bound a single account;
they are not a size limit on the tables.

## CAPTCHA on sign-in

Cloudflare Turnstile through Supabase Auth, so a script cannot mint accounts or anonymous
identities. CAPTCHA protection is a setting of the whole project: once it is on, Supabase refuses
every sign-in request without a token, the anonymous sign-in of analytics included. With
`VITE_TURNSTILE_SITE_KEY` set, the apps send one:

| Sign-in                                                    | Check                                                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Header menu, submit dialog, Admin                          | Shown in the form; the button waits for it. The header menu runs it when the menu opens.       |
| Landing page's Sign In menu                                | Shown in the form while it is open, which is the only time the page loads Cloudflare's script. |
| Storage, Cala's Share data, Admin's Shares                 | As above, when shares use this project (no `VITE_DONATION_SUPABASE_*`).                        |
| Anonymous sign-in of analytics (a browser with no session) | Not shown. A check that cannot finish on its own gives no sign-in: no analytics that load.     |

Setup, in this order: (1) a Turnstile widget (mode Managed) in the CaLab Cloudflare account for
`calab.miniscope.org`, `dev.calab.miniscope.org` and `miniscope.github.io` (add `localhost` for
local sign-in); a project that shares the widget of the donation project uses the same site key
and secret key; (2) set the repository variable `TURNSTILE_SITE_KEY` to its site key and deploy
the apps (`VITE_TURNSTILE_SITE_KEY` in `.env` locally); (3) in the project, Authentication →
Attack Protection, turn on CAPTCHA protection with provider Turnstile and the widget's secret
key. To turn it off, reverse the order. A build with the site key against a project without
CAPTCHA protection still works (Supabase ignores the token); a build without it against a project
with protection cannot sign in at all.

A browser that already has a session (anonymous or not) keeps it: refreshing a session needs no
token.

## Edge Functions

CaLab uses three Edge Functions:

- `geo-session`: server-side GeoIP resolution during analytics session creation.
- `donation`: review and lab ingest of the recordings donated from cala; takes no uploads (see below).
- `share`: the backend for CaLab shares (Storage page, cala Share data; see below).

### Deploying the Edge Function

You need the Supabase CLI. On Linux/WSL:

```bash
# Download the CLI binary
curl -fsSL https://github.com/supabase/cli/releases/latest/download/supabase_linux_amd64.tar.gz | tar xz -C /tmp

# Log in (opens browser for access token)
/tmp/supabase login

# Deploy from the repo root
cd /path/to/CaTune
/tmp/supabase functions deploy geo-session --no-verify-jwt --project-ref <your-project-ref>
```

On macOS with Homebrew:

```bash
brew install supabase/tap/supabase
supabase login
supabase functions deploy geo-session --no-verify-jwt --project-ref <your-project-ref>
```

Your project ref is the subdomain in your Supabase URL (e.g., `abcdefghijk` from `https://abcdefghijk.supabase.co`).

The Edge Function uses `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` which Supabase auto-injects — no extra configuration needed.

`geo-session` reads at most 4 KiB of request body (413 beyond), refuses a field of the wrong
type, length or shape with 400 (the shapes of the `analytics_sessions` CHECKs of migration `028`;
nothing is truncated), verifies the caller with Supabase Auth before it looks up the IP's
country, and stores a `cf-ipcountry` / `cf-region` header only when well formed. A database error
is written to the function log; the caller gets a fixed message (429 for the sessions-per-day
cap, otherwise 500). Tests:
`cd supabase/functions/geo-session && deno test --allow-env --allow-net index.test.ts`.

### `donation` Edge Function

Review, withdrawal and lab ingest of the recordings in `cala_donations`
(migrations `020` and `021`). It takes no uploads: `create`, `upload_url` and
`finish` answer `410 Gone`, and it can only read, copy and delete objects in
the bucket. Data is shared through the `share` function below. Admin actions
verify the caller's Supabase session themselves; lab ingest uses the
`x-ingest-token` header instead of a JWT, so deploy without gateway JWT
verification:

```bash
supabase functions deploy donation --no-verify-jwt --project-ref <your-project-ref>
supabase secrets set --project-ref <your-project-ref> \
  R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=... \
  INGEST_TOKEN="$(openssl rand -hex 32)"
```

| Secret                                                                   | Purpose                                                                                                   |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Cloudflare R2 bucket via the S3 API.                                                                      |
| `INGEST_TOKEN`                                                           | Shared secret of the lab-server ingest job (at least 32 characters; ingest is disabled without it).       |
| `DONATION_STALE_HOURS`                                                   | Optional. An upload unfinished after this many hours is withdrawn and its files deleted (default 48).     |
| `DONATION_EXTRA_ORIGINS`                                                 | Optional. Comma-separated extra CORS origins (e.g. preview deploys). localhost is not allowed by default. |

Bucket setup: a lifecycle rule that expires objects under `pending/` after a
few weeks removes whatever an upload URL signed before this function stopped
taking uploads may still have written. Tests:
`cd supabase/functions/donation && deno test --allow-env --allow-net index.test.ts`.

### `share` Edge Function

Backend for CaLab shares
(`docs/superpowers/specs/2026-12-08-calab-data-storage-design.md`; actions and
shapes in `docs/superpowers/plans/2026-12-08-calab-shares.md`). The only writer
of `shares` (apply migrations `022` to `027` first) and the only
holder of the R2 keys. Each login has its own storage limit; a share is seen
by its uploader and admins only. `create` records the sharing terms version
(`SHARE_TERMS_VERSION` in the function and in `@calab/community`; bump both
together when the terms change). Same bucket and R2 keys as `donation`, and
the same `INGEST_TOKEN` unless `SHARE_INGEST_TOKEN` gives the function its
own; objects go under `shares/<share_id>/`. Deploy
without gateway JWT verification (the lab server's pull job uses
`x-ingest-token`):

```bash
supabase functions deploy share --no-verify-jwt --project-ref <your-project-ref>
supabase secrets set --project-ref <your-project-ref> SHARE_NOTIFY_EMAILS=... SHARE_ADMIN_URL=...
```

| Secret                                                                                   | Purpose                                                                                                                                              |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `INGEST_TOKEN` | As for `donation` (already set if `donation` is deployed in the same project). The R2 key lists and deletes objects too.                             |
| `SHARE_INGEST_TOKEN`                                                                     | Optional. The pull job's token for this function alone (at least 32 characters). Unset: `INGEST_TOKEN` is used. Set but shorter: ingest is disabled. |
| `SHARE_MAX_BYTES`                                                                        | Optional. Per-share limit in bytes (default 500 GiB).                                                                                                |
| `SHARE_USER_LIMIT_BYTES`                                                                 | Optional. Storage per user: bytes of their shares not rejected or deleted (default 500 GiB).                                                         |
| `SHARE_MAX_OPEN_PER_USER`                                                                | Optional. Shares per user that are uploading or awaiting review (default 3).                                                                         |
| `SHARE_GLOBAL_CAP_BYTES`                                                                 | Optional. Bytes R2 may hold at once: the shares the lab server has not pulled yet (default 1 TiB).                                                   |
| `SHARE_NEW_USER_LIMIT_BYTES`                                                             | Optional. Storage of an account before one of its shares is approved (default 25 GiB).                                                               |
| `SHARE_NEW_USER_MAX_OPEN`                                                                | Optional. Shares such an account may have uploading or awaiting review (default 1).                                                                  |
| `SHARE_NEW_POOL_BYTES`                                                                   | Optional. Bytes all such accounts may hold together (default 250 GiB).                                                                               |
| `SHARE_STALE_HOURS`                                                                      | Optional. An upload without activity for this many hours is deleted, multiparts aborted (default 48).                                                |
| `SHARE_UPLOAD_DEADLINE_HOURS`                                                            | Optional. A share still uploading this many hours after create is deleted, active or not (default 168).                                              |
| `SHARE_EMPTY_UPLOAD_HOURS`                                                               | Optional. A share still uploading this many hours after create is deleted if R2 holds no byte of it (default 2).                                     |
| `SHARE_PULL_GRACE_HOURS`                                                                 | Optional. Hours R2 keeps a share's objects after the lab server confirmed its pull (default 72).                                                     |
| `SHARE_MAX_CREATES_PER_DAY`                                                              | Optional. Shares one user may create in 24 h, deleted ones included (default 10).                                                                    |
| `RESEND_API_KEY`, `SHARE_NOTIFY_EMAILS`                                                  | Optional. Review email to these comma-separated addresses when a share finishes uploading, and the usage alerts.                                     |
| `SHARE_NOTIFY_FROM`, `SHARE_ADMIN_URL`                                                   | Optional. Sender (default `onboarding@resend.dev`) and a review link in the email.                                                                   |
| `SHARE_EXTRA_ORIGINS`                                                                    | Optional. Comma-separated extra CORS origins (e.g. preview deploys). localhost is not allowed by default.                                            |

R2 is transfer, not storage. The lab server (solaris, `python/scripts/backup_shares.py`)
pulls every finished share, reviewed or not, and confirms each verified copy
with `ingest_done` (`backed_up_at` set). The share's objects stay in R2 for a
grace period of `SHARE_PULL_GRACE_HOURS` after that; then the purge on
`ingest_list` deletes them (`objects_purged` true; a failed delete is retried
by the next call) and the lab server holds the only copy. Review is
independent of the pull:

- `ingest_list` answers `pull` (finished shares still in R2; `reviewed` says
  whether a share is approved already), `promote` (pulled unreviewed, approved
  since) and `remove` (deleted or rejected: the lab server removes its copy
  and confirms with `ingest_removed`).
- `pull` comes in pages, oldest upload first, each at most 8 MiB of JSON (one
  share alone if its file list is larger): an answer with a `next_cursor` has
  more, and `{"action": "ingest_list", "cursor": <next_cursor>}` asks for the
  next page. The script accepts answers up to 32 MiB. A cursor stays good while
  shares leave the list, so the script pulls a page before it asks for the
  next, and a share that fails run after run never keeps later ones waiting.
  Only the first page (no cursor) carries `promote` and `remove` (1000 shares
  each at most) and runs the stale sweep and the purge.
- The stale sweep and the purge never keep the lists back: each stops after
  10 s (the purge after 100 shares) and leaves the rest to the next call, a
  failure is logged, and a share's objects are deleted with DeleteObjects,
  1000 keys a request.
- During the grace period nothing can be added to a share: every upload action
  needs status `uploading`, and `ingest_done` aborts the multipart uploads S3
  still lists. The bucket cap counts the share until the purge. Admins can
  still download it.
- The grace period is there for a wrong `ingest_done` (a bug on the lab
  server, or somebody who holds the ingest token): R2 still has the files. To
  undo one, in the SQL editor:
  `UPDATE shares SET backed_up_at = NULL, status = CASE WHEN status = 'backed_up' THEN 'approved' ELSE status END WHERE id = '<share id>' AND NOT objects_purged;`
  The next run pulls the share again. If the token may have leaked, set a new
  one.
- An unreviewed share stays `uploaded` after its pull and keeps its open slot;
  on the lab server it sits under `unreviewed/` until an admin approves it.
  `ingest_done` with `reviewed: true` takes an approved share to `backed_up`.
- An account's storage (`SHARE_USER_LIMIT_BYTES`) and the new accounts' pool
  count every share not rejected or deleted, wherever its files are, so they
  bound what the lab server receives. Only the bucket cap counts R2 alone: the
  shares not pulled yet (`share_usage_total()`) plus the pulled ones in their
  grace period, which the function adds.
- Admins download from R2 until the purge; afterwards the files are on the lab
  server only.
- When a share finishes uploading while others have waited more than 24 h for
  their pull, the review email says so: the pull job is not running, or the
  lab server's disk is below its free-space floor.

Deploying this over the earlier flow (R2 kept every approved share): apply
`027`, deploy the function, then install the new `backup_shares.py` on the
lab server (the earlier script stops with "no approved/deleted lists" against
the new function and changes nothing). The next `ingest_list` calls then
delete from R2 the objects of every share `backed_up` longer than the grace
period ago.

The function and `backup_shares.py` are deployed apart, in either order:

- A function that pages with a script that does not follow `next_cursor`: the
  script works off the first page each run and ignores the cursor. Every
  answer is bounded, but shares that fail every run and fill the first page
  (8 MiB of file lists) keep the later ones waiting until the script is
  updated.
- A script that follows `next_cursor` with a function that does not page: the
  answer has no `next_cursor`, so the script takes it as the whole list, and
  never sends a cursor.

To give the function its own token: add `SHARE_INGEST_TOKEN` to
`ingest.env` on the lab server first (the script then sends it; `ingest_donations.py`
keeps `INGEST_TOKEN`), then set the secret. Between the two steps the pull
answers 401 and changes nothing.

Allowed origins are the deployed sites only, in all three functions. For local
work use the Storage page's fixture mode, or serve the function locally
(`supabase functions serve`) with `http://localhost:5173` in its
`*_EXTRA_ORIGINS`; do not add localhost to the deployed function's secrets.

Abuse protection: anyone with an email address can sign in, and R2 has no
spending limit, so the limits are what bounds the bill.

- **Tiers.** An account is `approved` once the CaLab team has approved one of
  its shares (admins always are). Until then it is `new`:
  `SHARE_NEW_USER_LIMIT_BYTES` of storage and `SHARE_NEW_USER_MAX_OPEN` open
  shares, and all new accounts together hold at most `SHARE_NEW_POOL_BYTES`.
  Throwaway accounts can therefore fill the pool, not the bucket; approving a
  share moves its account out of the pool, rejecting one frees the space.
  `share_create` decides the tier in the same locked call that inserts.
- **Empty uploads.** `create` reserves the share's declared size at once. A
  share still `uploading` `SHARE_EMPTY_UPLOAD_HOURS` after create is deleted
  if R2 holds no byte of it: no non-empty object, and no stored part in its
  recorded multipart uploads (the first 64 of them). The function asks R2;
  asking for upload URLs proves nothing. One stored part keeps a slow upload,
  which then falls under `SHARE_STALE_HOURS` and
  `SHARE_UPLOAD_DEADLINE_HOURS`. The sweep runs on the uploader's own calls
  and, for everyone, on the pull job's `ingest_list`.
- **Usage alerts.** A `create` that takes the bucket past 50 % or 80 % of
  `SHARE_GLOBAL_CAP_BYTES`, or the new accounts past those shares of their pool,
  emails `SHARE_NOTIFY_EMAILS`. A full new-account pool with few known labs in
  the review queue is the sign of abuse.
- **CAPTCHA on sign-in.** Cloudflare Turnstile through Supabase Auth, so a
  script cannot mint accounts. Setup, in this order: (1) create a Turnstile
  widget in the CaLab Cloudflare account for `calab.miniscope.org`,
  `dev.calab.miniscope.org` and `miniscope.github.io` (add `localhost` for
  local sign-in); (2) set the repository variable `DONATION_TURNSTILE_SITE_KEY`
  to its site key and deploy the apps (`VITE_DONATION_TURNSTILE_SITE_KEY` in
  `.env` locally); (3) in the donation project, Authentication → Attack
  Protection, turn on CAPTCHA protection with provider Turnstile and the
  widget's secret key. From step 3 on, a sign-in without a token is refused,
  so every app that signs in to this project (Storage, Cala, Admin) must be
  deployed with the site key first. To turn it off, reverse the order. Where
  shares use the community project, its CAPTCHA applies instead ("CAPTCHA on
  sign-in" above).
- There is no per-IP limit: a campus shares few addresses, so a cap would lock
  out labs. Supabase Auth's own per-IP rate limits on sign-in emails stay on.

Access: user actions verify the caller's session with Supabase Auth and need a
real sign-in (`is_anonymous` exactly `false`; anything else is refused). The
ingest actions need `x-ingest-token` and nothing else: the public anon key
grants nothing (RLS hides every share from it, and `025` revokes the table
privilege), so the pull job does not send it.

Validation is done by the function; the checks in the apps only give feedback.
`create` refuses unknown fields, validates `meta` against a fixed schema
(`META_RULES`: known keys, types, ranges, lengths; raw imaging needs indicator,
species, brain region, scope and frame rate) and the file list (names, sizes,
kinds, extensions). `finish` reads the size and the first 4 KiB of every stored
file and refuses, with 415, a file whose content does not match its extension
(`CONTENT_RULES`: e.g. an `.avi` that is not RIFF/AVI, a `.zip` or `.npz` that
is not a zip or is password protected, a `.csv` with binary content);
`upload_complete` runs the same check on its file so a wrong file is reported
early. `.rhd` and `.smr` have no content rule. The check keeps out content that
is plainly something else than its name says; it does not make a file safe to
open, and what is inside an archive is not inspected.

Every file uploads as S3 multipart (64 MiB parts; a small file is one part,
an empty one is written by the function), with part URLs valid 15 minutes, so
no URL can store an object once the upload is aborted. Unfinished upload ids
are kept in `shares.uploads` (file name to upload id) so an upload resumes
after a reload; `delete`, reject and the stale sweep abort them, plus anything
ListMultipartUploads still finds under the share's prefix, and delete the
objects; `ingest_list` repeats that once every URL has expired
(`objects_purged`). Uploaders can only cancel an unfinished upload; finished
shares are deleted and downloaded by admins only (downloads are signed as
`attachment`, `application/octet-stream`, and end once the purge has emptied
R2 of the pulled share). A file name is 1 to 200 of `[A-Za-z0-9._ -]` and
starts with a letter or digit; a stored share's names are read under the wider
`STORED_FILE_NAME` (no leading dot), by downloads and by the pull. Bucket setup: the
CORS rule must also allow `PUT` from the app origins and **expose the `ETag`
header** (the browser reads each part's ETag), and keep a lifecycle rule that
aborts incomplete multipart uploads after a few days. Tests:
`cd supabase/functions/share && deno test --allow-env --allow-net index.test.ts`.

## Admin role setup

The admin dashboard requires `app_metadata.role = 'admin'` on the user's auth record.

To grant admin access via the Supabase Dashboard:

1. Go to **Authentication** > **Users**.
2. Find the user, click the **three dots** menu > **Edit User**.
3. In the **App Metadata** field, set or merge: `{"role": "admin"}`
4. Click **Save**.
5. The user must **sign out and sign back in** for the JWT to include the new role.

The role belongs to one Supabase project. Where shares live in a project of their own
(`VITE_DONATION_SUPABASE_*`), an admin of the community project sees every tab and signs in to
the shares project inside the Shares tab; an admin of the shares project alone signs in under
"Shares only" on the dashboard's sign-in card and sees the Shares and Legacy donations tabs.

## Adding a new app

1. Copy `000_base_template.sql` and replace `<app>` with your app name.
2. Add app-specific columns in the marked section.
3. Run the new migration in Supabase SQL Editor.

## Seed data

`seed/field_options_seed.sql` uses `ON CONFLICT DO NOTHING`, so it is safe to
re-run without duplicating rows.

## Environment variables

Set these in your `.env` file at the repo root (used by Vite during development):

```
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

For GitHub Pages deployment, these are set as repository secrets:

- `SUPABASE_URL` → mapped to `VITE_SUPABASE_URL` in the deploy workflow
- `SUPABASE_ANON_KEY` → mapped to `VITE_SUPABASE_ANON_KEY` in the deploy workflow

Community features gracefully degrade when credentials are not configured — the apps work fully offline.

## Privacy

Analytics collects: anonymous session ID (per-tab), country/region (resolved server-side: the `geo-session` function sends the IP once over HTTPS to a geolocation service, ipwho.is with geojs.io as a backup, and never stores or logs it; Supabase's gateway does not forward a country header), browser family, screen dimensions, referrer domain, app name/version, and event names (lowercase slugs, validated by shape since migration 017).

Where the project asks for a CAPTCHA, the browser loads Cloudflare Turnstile
(`challenges.cloudflare.com`) before its first anonymous sign-in and when a sign-in form is shown;
Cloudflare then sees the request as it sees any page load. Opting out of analytics skips the
first of the two.

**Not stored:** IP addresses, full user agent strings, full referrer URLs, file contents or names, persistent cross-session identifiers.
