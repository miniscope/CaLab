# Data donation

A **Donate data** button in browser cala lets users send a raw recording to the
CaLab team, compressed without loss, with metadata. Every donation is
**CaLab only**: the recording stays on the lab server and is used only by the
CaLab team to develop and benchmark cala. The raw data is never shared.

Status:

- 2026-11-23: built and merged (PR #452), with a "public on DANDI" option.
- 2026-12-08: DANDI route removed; the next design is
  docs/superpowers/specs/2026-12-08-calab-data-storage-design.md (on branch
  docs/calab-data-storage-spec).

## Why people donate

1. **cala gets better on their kind of data.** Every donation can go into the
   cala benchmark set, and the pipeline is developed and tuned against it. A
   lab with an unusual region, indicator or scope makes sure cala works for
   that setup.
2. **Credit.** The CaLab team acknowledges every donor lab in any paper that
   uses their data, logged per donation (`in_benchmark` / `benchmark_note`).

The panel (bottom of the Run tab) states these, that a single raw recording is
enough (no processing), and the 10 GB cap (after compression, ~40 min of
600x600 V4). "My donations" (in the panel and on cala's start page) shows each
donation's state. Uploads left unfinished for 48 h are withdrawn automatically
(`DONATION_STALE_HOURS`).

## Data flow

```text
browser cala            Supabase (donation project)     Cloudflare R2     lab server (solaris)
────────────            ───────────────────────────     ─────────────     ────────────────────
form
decode → CALARAW1 → gzip → OPFS
   │ create ──────────▶ edge fn `donation`: auth, caps,
   │                    row (uploading)
   │ PUT chunks ─────────────────────────────────────▶ pending/<id>/
   │ finish ──────────▶ sizes + magic → uploaded
                        admin: preview, approve ──────▶ approved/<id>/
                        ingest_list / download_url ◀───────────────────── hourly pull (outbound only)
                                                                          strict parse, read-only store
                        ingest_done → ingested ◀───────────────────────── R2 copy deleted
```

Status machine:

```text
uploading → uploaded → approved → ingested
                     ↘ rejected
uploading | uploaded | approved → withdrawn   (by the donor)
```

Supabase holds only rows, auth and the edge function; files never touch
Supabase Storage. The lab server (`python/scripts/ingest_donations.py`) only
makes outbound requests and holds only the ingest token (no R2 keys, no
Supabase service key).

## Metadata (table `cala_donations`, migration `020_cala_donations.sql`)

- `id`, `user_id`, `created_at`, `updated_at`, `status`
- Biology: `indicator`, `species`, `brain_region`, `expression`,
  `preparation`, `behavior`
- Optics: `scope`, `fps`, `width`, `height`, `n_frames`, `bytes_per_pixel`,
  `depth_um`, `led_power`
- Provenance: `cala_version`, `dataset_hash`
- Files: `declared_bytes`, `n_chunks`, `files`
- Consent: `license` (always `lab-use-only` for new rows), `rights_attested`,
  `protocol_attested`, `contact_ok` (always true: signing in with an email
  already lets the team reach the sharer)
- Credit: `credit_name`, `credit_lab` (both required)
- Benchmark and review: `in_benchmark`, `benchmark_note`, `review_note`,
  `notes`

Migration `021_cala_donations_public.sql` (from the DANDI route) is still
applied: its columns (`sharing`, subject fields, `dandi_path`,
`published_at`), the `published` status and the `cala_donations_public` view
stay in the database, unused, until a later migration drops them. The edge
function writes `sharing = 'lab'` and `license = 'lab-use-only'` on every new
row (021's CHECK requires the two to agree), and still accepts and ignores
the DANDI fields older cala versions send (a `public` choice is refused).
`ingest_list` returns whole rows, so `sharing` is always `lab`.

At ingest the edge function adds the sharer's sign-in email (`contact_email`)
to `ingest_list`; the lab server keeps it in `contact.json` (mode 0400) next to
the recording, never in `donation.json` or the notification email.

## Consent and deletion

- Checkboxes (both required): the donor has the right to share the data with
  the CaLab team, and it was recorded under an approved animal protocol.
- Withdraw in the app until ingested; after that, people contact the CaLab
  team (plain text in the panel), and the recording is deleted from the lab
  server.

## What a donation contains

All objects go under `pending/<donation_id>/` in the R2 bucket.

| File                                   | Format             | Purpose                                             |
| -------------------------------------- | ------------------ | --------------------------------------------------- |
| `frames-0000.calaraw.gz`, `-0001`, ... | `CALARAW1` + gzip  | Every frame as decoded, native bit depth            |
| `timestamps.csv`                       | CSV, optional      | Frame timestamps if the recording has them          |
| `meta.json`                            | JSON (also in row) | Metadata, cala version, source file list (no paths) |

`CALARAW1`: each chunk file is a plain gzip of a 40-byte header (magic, width,
height, first frame, frames in chunk, frames in recording, bytes per pixel,
predictor, fps) and ~64 MB of whole frames; byte layout in
`packages/io/src/calaraw.ts`, Python reader `python/src/calab/_calaraw.py`,
cross-language fixtures in `packages/io/src/__fixtures__/`. Codec: up
predictor plus the browser's `CompressionStream('gzip')`, 1.65x on V4
(measured 2026-11-19; re-run with `apps/cala/scripts/donation-codec-bench.mjs`).

## Caps and cost

- Per donation ≤ 10 GB compressed, per user ≤ 2 donations not yet ingested,
  global cap on bytes in the bucket (`DONATION_GLOBAL_CAP_BYTES`).
- R2 is transit only (deleted after ingest), so it stays within the 10 GB-month
  free tier in normal use; egress is free.
- Real long-term cost: solaris disk, ~3 TB per year at 50 donations/month
  (20-min V4 sessions).

## Security

| Risk                              | Mitigation                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Anyone uploads anything           | Real sign-in required; anonymous sessions rejected.                                                    |
| Huge uploads / cost               | Caps checked before presigning; signed content length per PUT; global bucket cap.                      |
| Arbitrary files                   | Only chunk, timestamp and meta names; finish checks sizes and the gzip + `CALARAW1` magic.             |
| Malicious bytes on the lab server | Pull only `approved/`; strict CALARAW and sidecar parsing; read-only storage; `.rejected/` quarantine. |
| Non-imaging content               | Admin preview (mean image, frames) before approval.                                                    |
| Lab server exposure               | Outbound only; holds the ingest token, nothing else.                                                   |
| Leaked keys                       | R2 keys only in edge function secrets.                                                                 |

## To go live (needs people, not code)

Done on the test setup (2026-11-20): Supabase project `Cala` (donations
only), R2 bucket `calab-donations` with CORS and lifecycle rules, Gmail SMTP
for sign-in, Resend notification email, solaris ingest (`~/calab-ingest`,
hourly systemd user timer into `/mnt/data_1/mbrosch/calab_donations`), live
build defaults in `deploy.yml`.

Still open:

1. **UCLA IT / data policy:** OK to hold other labs' data on solaris.
2. **Pilot** with 2–3 known labs before announcing it.
3. **DANDI leftovers:** repository variables `DONATION_DANDISET` /
   `DONATION_DANDI_INSTANCE`, the DANDI keys in `~/calab-ingest/ingest.env`
   and `donation_to_nwb.py` on solaris are no longer used.
