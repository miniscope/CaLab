# Share data

The **Share data** panel (bottom of the Run tab) shares the open recording
through CaLab storage, compressed without loss, with its metadata. The storage
service itself (shares, limits, review, backup) is designed in
[docs/superpowers/specs/2026-12-08-calab-data-storage-design.md](../../../docs/superpowers/specs/2026-12-08-calab-data-storage-design.md);
this page covers cala's side.

Who sees a share: the sharer and the CaLab team. Nothing is public. Each
sign-in has 500 GB of storage (a new account starts with 25 GB and one share
at a time, until the CaLab team has approved its first share); the panel shows how much is used and how many
shares await review (at most 3 at a time). A finished share moves to the lab
server, where the CaLab team reviews it; the upload storage only holds it on
the way. Once uploaded, files can only be deleted,
not downloaded, and only the CaLab team deletes a finished share (on
request). The sharer can cancel an unfinished upload, in cala ("My shared
recordings", **Cancel upload**) or on the Storage page.

Required before the button enables: your name and lab (credit; the edge
function refuses a share without them) and both boxes, "I am authorized to
share this data" and the animal protocol. Right above the button the panel
says the data is used only inside the CaLab team to develop and test the
CaLab tools and is never published or shared outside CaLab. There is no
benchmark opt-in: cala always sends `benchmark_ok: true`.

## Flow

```text
form (title, biology/optics, credit, consent)
  │ getShareLimits      refuse early: per share, open shares (3), your storage, the bucket
  │ share worker        decode → CALARAW1 → gzip → OPFS (frames-NNNN.calaraw.gz)
  │ sha256File          every file: chunks, timestamps.csv, meta.json
  │ createShare         app 'cala', kinds ['raw-imaging'], files [{name, bytes, sha256, kind}]
  │ uploadShareFile     each file in order (multipart, one part per 64 MiB, resumable)
  │ finishShare         → uploaded (awaiting review); local OPFS copies deleted
```

Code: `src/workers/share-worker.ts` (encode), `src/lib/share-runner.ts`
(steps above, without the DOM), `src/lib/share-store.ts` (app state, OPFS,
lists), `src/components/SharePanel.tsx` (form, progress, list). The client is
`@calab/community` (`share-service.ts`, `share-upload.ts`, `share-hash.ts`).

A failed hash, create, upload or finish keeps the encoded files: **Try again**
continues where it stopped, **Discard** deletes the share (if created) and the
local files. Cancel deletes a created share.

`meta` of the share holds the form's biology and optics fields (indicator,
species, brain region, scope, expression, preparation, behavior, depth, LED
power) and the recording's facts (`fps`, `width`, `height`, `n_frames`,
`bytes_per_pixel`, `cala_version`, `dataset_hash`).

## What a share holds

| File                                   | Format            | Purpose                                             |
| -------------------------------------- | ----------------- | --------------------------------------------------- |
| `frames-0000.calaraw.gz`, `-0001`, ... | `CALARAW1` + gzip | Every frame as decoded, native bit depth            |
| `timestamps.csv`                       | CSV, optional     | Frame timestamps if the recording has them          |
| `meta.json`                            | JSON              | Metadata, cala version, source file list (no paths) |

`CALARAW1`: each chunk file is a plain gzip of a 40-byte header (magic, width,
height, first frame, frames in chunk, frames in recording, bytes per pixel,
predictor, fps) and ~64 MB of whole frames; byte layout in
`packages/io/src/calaraw.ts`, Python reader `python/src/calab/_calaraw.py`.
Codec: up predictor plus the browser's `CompressionStream('gzip')`, 1.65x on
V4 (re-run with `apps/cala/scripts/share-codec-bench.mjs`).
