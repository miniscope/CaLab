# Handling shared files safely (downstream of the pull)

Shares are **attacker-controllable**: any signed-in user can upload them, the
`share` edge function only sniffs each file's header magic (it does not parse the
body), and solaris pulls accepted shares **without human approval**. The pulled
bytes sit quarantined read-only; the risk moves to whatever code later _opens_
them. CaLab's own readers are hardened (CALARAW1 reader, `io.py` `np.load`), but
any analysis tool a person points at a share must follow the rules below.

The golden rule: **never run a general-purpose loader in its unsafe mode on a
share, and do the opening inside the sandbox in the last section.**

## Per-format rules

| Format(s)                                            | Load it like this — never the unsafe default                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.npy` / `.npz`                                      | `numpy.load(path, allow_pickle=False)` — **always**. `allow_pickle=True` on a hostile file is arbitrary code execution. `.npz` is a zip: see the bomb/slip rules below.                                                                                                                                                                                                                            |
| `.zip` / `.npz`                                      | Bounded extraction only. Before extracting, reject if the entry count, any entry's uncompressed size, or the total uncompressed size exceeds a fixed budget (a **decompression bomb** is KB on disk, TB on extract). Reject any entry whose normalized path escapes the target dir (**zip-slip**: an entry named `../../x`). Prefer reading members in-memory with a size limit over `extractall`. |
| `.yaml`                                              | `yaml.safe_load` only. `yaml.load(...)` / `Loader=FullLoader` can construct arbitrary Python objects (RCE). Better: don't accept YAML as a data format; use JSON.                                                                                                                                                                                                                                  |
| `.h5` / `.nwb` / `.slp` / `.mat` (v7.3)              | HDF5. Open read-only and **do not follow external links** (h5py: set the file access property `fapl.set_fileaccess(...)` / use `h5py.File(..., 'r')` and never open files whose external links you have not vetted — an external link can point at an arbitrary host path). Keep libhdf5 current (it has had memory-corruption CVEs).                                                              |
| `.mat` (v5)                                          | `scipy.io.loadmat` is generally safe; keep scipy current.                                                                                                                                                                                                                                                                                                                                          |
| `.avi` / `.mkv` / `.mp4` / `.mov` / `.tif` / `.tiff` | Decoded by native libs (ffmpeg/libav, libtiff) that have a long CVE history. Keep them patched; decode inside the sandbox; never pass a share's filename into a shell.                                                                                                                                                                                                                             |
| `.pdf`                                               | Treat as hostile; render/parse only in the sandbox with an updated library. Don't accept it as a data format.                                                                                                                                                                                                                                                                                      |
| `.csv` / `.tsv` / `.json` / `.txt` / `.md`           | Low risk as data. Still: cap the bytes you read, and never `eval` / `exec` a cell or field.                                                                                                                                                                                                                                                                                                        |

## General rules, whatever the format

- **Never** `pickle.load`, `eval`, `exec`, `yaml.load`, `np.load(allow_pickle=True)`,
  `subprocess`/`os.system` with a share-derived path or field, or `import` from a
  share directory.
- Validate before you trust: a filename, a `meta.json` field, a declared shape or
  frame count is attacker input. Bound every allocation and every loop that a
  header drives.
- Keep the quarantine: shares stay read-only (files `0444`, dirs `0555`) until a
  person has reviewed them. Process a copy, never the original.

## Run the processing in a sandbox

The single control that neutralizes this whole class — bombs, decoder CVEs, a
loader someone forgot to pin — is to open shares in a locked-down container with
**no network** and hard resource limits. Example with `podman` (or `docker`;
`podman` runs rootless, which is stronger):

```bash
podman run --rm \
  --network none \                 # no exfiltration / no callbacks
  --read-only \                    # root FS immutable
  --tmpfs /tmp:size=512m \         # scratch, capped
  --user 65534:65534 \            # nobody; never root
  --cap-drop ALL \                 # no Linux capabilities
  --security-opt no-new-privileges \
  --memory 4g --memory-swap 4g \   # OOM-kills a bomb instead of the host
  --pids-limit 256 \               # no fork bomb
  --cpus 2 \
  -v /mnt/data_1/.../share_xyz:/in:ro \      # the share, read-only
  -v /mnt/data_1/.../out_xyz:/out:rw \       # results only
  calab-processor:pinned \
  python -I process_share.py /in /out
```

Key points:

- `--network none` is the most important flag: even if a parser is exploited, it
  cannot reach R2, the LAN, or the internet.
- `--memory` + `--pids-limit` turn a decompression or fork bomb into a clean
  OOM-kill of the container, not a host outage.
- Mount the share `:ro` and write only to a separate `:rw` output dir, so a
  compromised run cannot touch other shares or the pull state.
- Pin the image (`:pinned`, by digest) and rebuild it to pick up libhdf5 /
  ffmpeg / numpy security updates on a schedule.
- Run it as a systemd unit with `OnFailure=` alerting, the same way the hourly
  pull is scheduled.

If containers are not an option, the weaker fallback on solaris is a dedicated
unprivileged user with `ulimit -v` (address-space cap), `systemd` sandboxing
(`PrivateNetwork=yes`, `MemoryMax=`, `TasksMax=`, `ProtectSystem=strict`,
`NoNewPrivileges=yes`), and current libraries — but a container is the clean fix.

## Shrinking the accepted-type list (defense in depth)

Fewer accepted types = smaller surface. In `supabase/functions/share/index.ts`,
`KIND_EXTENSIONS`, consider dropping what carries the worst modes with no real
calcium-imaging use: `.zip` (generic, bomb/slip), `.yaml` (RCE; use JSON),
`.pdf`, and the ephys formats (`.abf`, `.rhd`, `.smr`) unless ephys is shared.
Keep `.npy`/`.npz` (suite2p / CaImAn), the HDF5 family, video, `.csv`/`.json`,
and `.tif` — all handled per the rules above.
