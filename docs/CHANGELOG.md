# Changelog

Repo-level changelog for the CaLab monorepo. Uses [Keep a Changelog](https://keepachangelog.com/) format.
Versions correspond to git tags (`v*`) and apply to the entire monorepo.

## [Unreleased]

### For developers and evaluation

- **Sharing always uses the community Supabase project.** The option of a separate project for shares is removed: the build variables `VITE_DONATION_SUPABASE_URL`, `VITE_DONATION_SUPABASE_ANON_KEY` and `VITE_DONATION_TURNSTILE_SITE_KEY` (repository secrets `DONATION_SUPABASE_URL` and `DONATION_SUPABASE_ANON_KEY`, repository variable `DONATION_TURNSTILE_SITE_KEY`) are no longer read, and Admin has no "Shares only" sign-in. `@calab/community` drops its `donation*` sign-in exports; sharing uses `user`, `authLoading`, `signInWithEmail` and `signOut`.

## [2.30.0] - 2026-12-17

One sign-in for sharing and the community, CAPTCHA support for sign-in, and CaBaNA's behavior checks. The deployed site keeps shares in the community Supabase project, where migrations `020`–`027` now apply. Cala, CaDecon and CaTune results are unchanged; a CaBaNA folder whose epoch files set different bout cleanup values gets none until it is set in Behavior checks (Changed below).

### Added

- Community sign-in: **CAPTCHA support for the community project.** With `VITE_TURNSTILE_SITE_KEY` set (repository variable `TURNSTILE_SITE_KEY`), the landing page's and the apps' header sign-in menus, the submit dialog and Admin show a Cloudflare Turnstile check and send its token, and the anonymous sign-in of analytics runs a check the visitor does not see, so CAPTCHA protection can be turned on in that Supabase project. Where shares use the community project, Storage, Cala's Share data and Admin's Shares use the same key. Setup: `supabase/README.md`, "CAPTCHA on sign-in".
- CaBaNA: **behavior checks pop-up, with bout fixes.** The behavior checks run with the behavior preparation: epochs per annotation file (errors and warnings), time markers outside the recording, frame-label conflicts between files, and labels blocked from analysis. Data visualization gets a Behavior pill and pop-up: one row per check per file, an epochs plot around the selected bout with previous/next stepping, a paged conflicts table and the blocked labels with reasons. The checks look at the bouts as annotated, so cleanup does not hide what they flag. **Merge bouts closer than** and **Remove bouts shorter than** (tick box and slider each) stay drafts until **Apply and mark reviewed**, then set `preprocess.bouts` for every file; the annotation files are never changed, and the panel reports how many bouts were merged and removed. Check limits are CaBaNA's defaults.

### Changed

- Storage, Cala, Admin: **one sign-in for sharing and the community.** The deployed site keeps shares in the community Supabase project, so the account that signs in for community submissions is the one that shares data, and the Admin panel's Shares tab needs no second sign-in. A separate project for sharing stays possible (`VITE_DONATION_SUPABASE_URL` and `VITE_DONATION_SUPABASE_ANON_KEY`).
- CaBaNA: **a folder config's bout cleanup becomes `preprocess.bouts`.** A CaBaNA folder config's per-file `merge_gap_s` and `min_duration_s` are not applied when the folder loads, so bouts are never cleaned twice and the behavior checks see the bouts as annotated. When every epoch file sets the same values they become `preprocess.bouts` in the folder's settings layer (same cleanup for the analyses, shown as ticked in Behavior checks, listed in Data setup; a value set in the pop-up overrides them). When the files set different values none is set, and a session note says to set it in Behavior checks.

### For developers and evaluation

- Sharing backend: the `share` and `donation` edge functions read the R2 settings without surrounding whitespace. A key saved with a trailing line break made every upload answer "internal error".

## [2.29.0] - 2026-12-16

Security hardening, and the CaBaNA port continues. Sign-in links, the landing page, data sharing, the community database, `load_minian` and the hosting scripts are hardened (Fixed and Security below). CaBaNA gains two more nulls for auROC, quality-check pop-ups for position and timing, and saved review marks; **its auROC, PETH and position-check results can change** (Changed below). Cala, CaDecon and CaTune results are unchanged. One migration, `028_insert_limits.sql`, for the community project.

### Added

- CaBaNA: **timing checks of the recording clocks** in `crates/cabana` (`qc::timing`), with WASM and `calab.cabana` bindings: dropped frames and jitter per clock, each neural file's frame count against its time stamps, how much of the neural recording the behavior camera covers, and two clocks' progress on one axis. Ported from CaBaNA's GUI with its limits and pass/warn/fail verdicts, and tested against CaBaNA's own outputs (`tests/fixtures/qc_timing.json`). Not shown in the app yet.
- CaBaNA: **behavior checks of annotations** in `crates/cabana` (`qc::behavior`, `qc::frame_labels`, `qc::labels`), with WASM and `calab.cabana` bindings: epoch start/stop pairs, per-epoch errors and notes (stop not after start, outside the session, bouts close together or short, labels with few epochs) with CaBaNA's limits and pass/warn/fail verdicts, merging and dropping short bouts, frame-label rows against the camera frames and where binary and categorical columns disagree, time markers outside the recording, and the label registry (a label in two files, frame-label conflicts). Ported from CaBaNA's GUI and tested against CaBaNA's own outputs on hand-made cases and every example session (`tests/fixtures/qc_behavior.json`); reading the files stays in `@calab/io`. Not shown in the app yet.
- CaBaNA: **quality-check pop-ups share one frame, with position and timing checks.** Checks on the left (pass, warning or failed, with value and limit), the selected check's plots in the middle and its controls on the right; the footer has **Continue without fixing** and **Apply and mark reviewed**. Position: lost frames, longest lost stretch and implausible jumps, with the trajectory and speed around each one, Previous / next through them, and per jump **Leave out**, **Keep as real** or **Not decided** (drafts until Apply; Leave out writes `preprocess.tracking.exclude_frames`). Timing: neural frame times, camera frame times (dropped frames and jitter) and how much of the recording the camera covers, with the clock-progress plot. The behavior pop-up is not part of this release.
- CaBaNA: **review marks are saved in the project, and a CaBaNA project's `processing.yaml` is read.** Marking a Data visualization box as reviewed writes one record per session to `calab-project/qc/<session>.json` when the folder is writable (otherwise the marks stay in the browser), with CaBaNA's test ids. `processing.yaml` is never written: with no CaLab record its review keys seed the session's marks, and its position limits (`lostPct`, `jumpPct`, `max_speed_cm_s`) and excluded frames become the session's settings. Rejected cells, annotation fixes, behavior limits and its `preprocess:` section are not applied, with a note on the session.
- CaBaNA: **auROC can test against the speed-matched shift** (`auroc.null` `speed_matched`), the CaBaNA framework's covariate-matched null: a circular shift is kept only when, for every matched behavior, the speed the shifted neural data sees is balanced with the observed speed (`speed_balance_tolerance`, 0.5). A behavior with less than `speed_match_min_s` (1 s) of scored time is not matched and not tested. Results show the shifts kept, the balance reached and the behaviors not matched. The circular shift stays the default, and speed bands remain the control for a speed confound. Results note: `tools/cabana-eval/results/2026-12-11-speed-matched.md`.
- CaBaNA: **auROC can test against the bout shuffle** (`auroc.null` `bout_shuffle`), the CaBaNA framework's `bout_shuffle`: the neural data stays and every bout of a behavior moves to a random free onset in the scored frames, keeping the number and lengths of bouts (`bout_gap_s`, 2 s, apart where there is room). Results show bouts moved, bouts left in place and surrogates that needed an overlap. The circular shift stays the default; the bout shuffle does not remove a speed confound. Results note: `tools/cabana-eval/results/2026-12-11-bout-shuffle.md`.
- CaBaNA: **optional bout cleanup** (`preprocess.bouts`): `merge_gap_s` joins bouts of one label that overlap or are closer than this, and `min_bout_s` then removes bouts shorter than this. Both are off by default (0), so existing projects and saved runs give the same results. It applies when a session's behavior is prepared, so every analysis gets the cleaned bouts, and the settings are saved with the run; Python has `cabana.clean_bouts`. A CaBaNA folder config's per-file `merge_gap_s` / `min_duration_s` are still applied at load: with the new settings on as well, those bouts are cleaned twice.

### Changed

- CaBaNA: **position checks follow CaBaNA's rules** (`qc::position_qc`, in the app's Position QC window and `calab.cabana.position_qc`). Verdicts are `pass`/`warn`/`fail`: lost samples fail above 5 %, the longest lost stretch (samples times the mean frame interval) warns above 1 s, and jumps fail when over 0.02 % of steps between neighboring tracked samples are faster than 60 cm/s. Speed is no longer measured across a bridged stretch, and steps at most two samples apart are one jump. The "too fast" tier is gone: `qc.jump_speed_cm_s` and `qc.event_merge_s` are removed (saved params that still name them load; the keys are ignored), `qc.max_speed_cm_s` defaults to 60 cm/s, and `qc.max_jump_fraction` (0.0002) and `qc.max_lost_stretch_s` (1 s) are new. Lost runs split into bridged and not bridged, and dropped camera frames, are shown only; the dropped-frame verdict is the timing check's. The arena badge warns below 95 % of positions inside (was 99 %). New `preprocess.tracking.exclude_frames` lists camera frame numbers left out as lost before gaps are bridged by the position file's frame numbers, which the app and `calab.cabana.preprocess_behavior(..., frames=)` pass; with no frame numbers a non-empty list is refused, and `qc::jump_rows` gives the samples a jump replaces. Tested against CaBaNA's own outputs (`tests/fixtures/qc_position.json`).
- CaBaNA: **auROC compares each behavior on its own samples**, as the CaBaNA framework's per-state masks do. A time bin partly in a behavior (bins "Leave out") is left out of that behavior's comparisons only, so it still counts for the other behaviors (before, it was left out of every comparison); a pair compared on bins also leaves out the bins with a frame in both behaviors. The new `auroc.guard_s` (default 0, off) leaves out samples this close to a behavior's own starts and ends, against smoothing spreading a response into the reference time; set it to twice the smoothing's standard deviation for smoothed neural signal. Every comparison stays in one run, so the max-statistic correction still spans a cell's comparisons. Results give, per comparison, the samples left out, and per cell the share of tied pairs (`tied_pairs`, information only: ties count one half and pull the auROC toward 0.5), also in the CSV, the `.npz`, WASM and `calab.cabana`. **Results change** for auROC runs with time bins and "Leave out" (the default bin rule).
- CaBaNA: **PETH epochs too close to the previous one give no event** (`peth.min_gap_s`, 1 s): an epoch or label run that starts less than 1 s after the previous one of the same behavior ended gives no event, as do overlapping epochs; they are counted as "too close" beside "too short" in the event table and results. `peth.statistic` picks the tested value: `studentized` (the default) or `difference`, the CaBaNA framework's default, to compare with older results; the reported values are the same either way.

### Fixed

- CaDecon: **the kernel loop realigns the counts before fitting the kernel shape.** The seed kernel rises too slowly (it carries a burst with one spike), so the first counts landed early; the free kernel then started late, and the bi-exponential, which must rise at the spike, turned that into a slower rise and a faster decay. Counts moved early and a kernel moved late explain the trace equally, so the loop corrected the timing only through that misfit and stopped part-way (simulated GCaMP6f at 30 Hz: peak 2.4 frames late, counts 0.5 frame early; bisected to #269). The shape fit now first moves the counts by the shift, in frames and in either direction, that fits best (`fit_biexponential_realigned`: every whole frame up to the free kernel's peak, then the vertex between the best frame and its neighbours; no cap), and discards the shift: the kernel keeps its rise at the spike and the next counting pass places the counts with it. This applies to the seed and every iteration, for one session or several. The shift is reported per iteration and in `results.json` (`count_shift_frames`, median over subsets); it is near 0 once the loop has settled. On 36 ground-truth recordings the summed correlation rises by 1.14 against the previous release, with four recordings lower by more than 0.05 (DS07, DS41, DS40, DS08); on 36 simulated Miniscope-like recordings the kernel is off by more than half an octave on 28% (was 56%). Not fixed by this: on dense firing one count can stand for a burst, and the kernel can still settle too wide.
- CaDecon: **the kernel shape fit is faster, with identical results.** Each exp(-t/tau) curve is computed once per fit and reused, every count shift's coarse score comes from closed-form sums with only the shifts that could be the best scored directly (a rounding bound decides which), and the grid search takes the sums that depend on one component once. Results are bit-identical to the direct computation (tests; 72 app runs). With the realignment, a run takes a median 0.81x the time of the previous release.
- Python: **`load_minian` refuses Zarr folders that could run code.** A Zarr folder names the codecs that decode it, and zarr's pickle codec runs code taken from the data, so a folder from someone else could execute code in `calab.load_minian` or `calab convert --format minian` (with older numcodecs releases, or with the pickle switch of newer ones turned on). The loader now reads only numeric or boolean arrays stored with blosc, zstd, zlib, gzip, lz4, bz2 or lzma compression and the delta and shuffle filters, and raises `ValueError` naming the dtype or codec for anything else, before it decodes any data. The path must be a directory. Minian's own output (Blosc) loads as before.
- Data sharing: **the `donation` function takes no uploads.** Its `create`, `upload_url` and `finish` actions answer 410 and it can no longer sign an upload to the bucket; an upload URL it handed out used to stay valid for an hour after the donation was withdrawn. Recordings are shared from Storage. Review and lab ingest of the recordings already donated are unchanged. The function needs a redeploy; `DONATION_MAX_BYTES`, `DONATION_GLOBAL_CAP_BYTES`, `DONATION_MAX_OPEN_PER_USER` and the `DONATION_NOTIFY_*` secrets are no longer read.
- Storage: **shares are harder to abuse and safer in transfer.** A share that has received no data two hours after it was started is removed, so it no longer holds space other new accounts need. The files of a share stay in the transfer bucket for 72 hours after the lab server confirmed its copy. The lab server's pull list comes in pages, so many large file lists cannot stop the pull, and cleanup never delays it. File names must start with a letter or a digit; the Storage page renames files that do not. Operators: new `share` secrets `SHARE_EMPTY_UPLOAD_HOURS`, `SHARE_PULL_GRACE_HOURS` and `SHARE_INGEST_TOKEN`, and an updated `backup_shares.py` (see `supabase/README.md`).
- All apps and the landing page (security): **a sign-in link no longer signs a browser in by itself.** A link opened in the browser that asked for it signs in as before. Any other link (opened in another browser, or sent by someone else) first shows the account it signs in to, and which sign-in it would replace, and signs in only on **Continue**; before, any address carrying sign-in tokens silently replaced the browser's sign-in, so a prepared link could make someone share data into another person's account. The link's tokens leave the address bar as the page loads. Sign-in links now return with a nonce in the query (`?signin=…`, `?donation_auth=…` for the sharing project), so Supabase's redirect allowlist entries must accept a query (`/**`).

### Security

- Community database: **limits on what one visitor or account can add.** One account holds at most 500 community submissions per app, 50 of them from the last 24 hours (a submit past that fails with "Daily submission limit reached" or "Submission limit reached"; deleting a submission frees its place), and the server sets a submission's date and id. One browser profile or account starts at most 200 analytics sessions in 24 hours; a session's fields are checked for type, length and shape by the `geo-session` function (400 for a field that does not fit, 413 for a request body over 4 KiB) and by the database; the 500 events of a session hold for parallel and multi-row inserts, and an event's time is the server's. `geo-session` verifies the caller before it looks up the country of the IP address and no longer returns database error text. Needs migration `028_insert_limits.sql` (then `019` again) and a redeploy of `geo-session`, both by hand; see `supabase/README.md`, "Insert limits".
- Landing page: **sign-in no longer loads code from a CDN.** The page fetched the Supabase SDK from jsDelivr at an unpinned `@2`, on the origin every app shares; it is now built into the site from the lockfile (`landing-supabase-*.js` beside the page, fetched on first use as before), and the build fails if the landing page loads code from another origin (`npm run check:landing-scripts`).

### For developers and evaluation

- Hosting: the deploy workflows build the site in one job and upload it from another, so the SSH deploy keys and the Pages grants are never on a machine that runs `npm ci` or the build. The dev site's cleanup script (`scripts/hosting/calab-dev-cleanup.sh`) removes only regular files inside the dev folder, whatever the file names (`npm run test:hosting`), and `setup-dev-site.sh` authorises the dev key with `rrsync -munge`, so an uploaded symlink is not served. On the server, keys authorised earlier need `-munge` added by hand: see "Releases and hosting" in `docs/CONTRIBUTING.md`.
- Cala engine: the transcendental functions (`exp`, `ln`, `sin`, `atan2`, …) come from the `libm` crate on every target (`crate::pmath`), so a native build computes the browser build's bits for Discover on preprocessed frames. The browser build's results are unchanged; native `qc_eval` outputs differ like a reseed. Results note: `tools/cala-eval/results/2026-12-14-portable-math.md`.

## [2.28.0] - 2026-12-14

CaBaNA follows the CaBaNA framework: its defaults, its wording, the smallest shift of the null, the multiple-comparison correction and place-map smoothing are the framework's, checked against the framework's own functions, and it opens CaBaNA session and project folders as well as Cala projects. Place cells need deconvolved events. The landing page's Data sharing panel is a compact card beside the steps, and the Miniscope logo sits beside the intro. **Results change:** CaBaNA runs give different results from v2.27.0 (defaults, smallest shift, correction, smoothing); Cala, CaDecon and CaTune are unchanged. `calab.cabana` in the Python package changes with CaBaNA's run record and ships on its own `py/v*` tag. No database migrations.

### Added

- CaBaNA: **opens CaBaNA session and project folders**, and folders holding several session folders (such as CaBaNA's `example_data/`), as well as Cala projects. The session config (`experiment.yaml`, `session.yaml` or `config.yaml`, recognized by its content) names the neural `.npy`, its timestamps and the behavior files; files it leaves out are matched by name with CaBaNA's GUI rules. Behavior is imported on the neural clock each time the folder opens, with the config's `merge_gap_s` and `min_duration_s` applied to the bouts, and the config's arena size, camera clock and gap limit are applied as a settings layer shown in Changes. Runs are saved into `calab-project/` inside the folder (a zip when it is opened read-only), with the SHA-256 of every CaBaNA file read; CaBaNA's own files are never written. Getting started, the Project page and Data setup show where each input comes from and what is not read (among others `processing.yaml`, so rejected cells are included, `analysis.yaml`, `trials.csv`, and `.npz`/`.mat` neural files).

### Changed

- Landing page: the Data sharing panel is a compact card that stays in view beside the steps while the page scrolls, instead of a column as tall as every step; all app cards are the same height; the Miniscope logo sits beside the intro.
- CaBaNA: **wording follows the CaBaNA framework.** US spelling; a behavioral time point is a "time marker" (epoch starts and ends are "onsets" and "offsets") and "event" means only a deconvolved neural event; behavior labels are "behaviors", "epochs" or "frame labels", not "states"; neural data is "neural data", "neural signal" or "deconvolved events", not "activity". Settings titles and descriptions, help notes, tables and run-record rows follow; saved projects, parameter keys and the `calab.cabana` API are unchanged.
- CaBaNA: defaults now match the CaBaNA framework. Place cells: a bin counts from 0.05 s of occupancy (was 0.2 s), and stability compares the first and second half by default (was interleaved 30 s blocks). The halves now split the frames that count (moving, inside the arena), as the framework does, rather than the whole session. PETH: window ±4 s (was ±5 s), baseline −4 to −1 s (was −2 to 0 s), response 0 to 1.5 s (was 0 to 2 s), epochs shorter than 1.5 s give no event (was no minimum), and 3 events are enough (was 5). Every value can still be changed in each analysis's settings.
- CaBaNA: **place cells need deconvolved events.** Spatial information is per event, so on cala's fluorescence traces the place-cell card is blocked with the reason (run CaDecon on the stream first), as is a file of events with a negative sample; negative samples are no longer read as 0, and `negative_samples_clipped` leaves the run record and `calab.cabana`. auROC and PETH still take either signal. Every results page names the neural signal it read (deconvolved events or fluorescence traces, and where from). A `.npy` attached as a session's neural data must say which signal it holds.
- CaBaNA: **the smallest shift of the null comes from the autocorrelation** (`null.min_shift_rule` `autocorrelation`, the default): 3 × the longer autocorrelation time of the neural signal (median over cells) and of the behavior, at least 5 s and at most 25 % of the session; PETH reads only the neural signal and raises the shift to the event window. `fixed` uses `min_shift_s` (20 s). Results and run records give the shift used and how it was set.
- CaBaNA: **the multiple-comparison correction is set per analysis** (`inference.correction` is gone): auROC defaults to the max-statistic across the comparisons of a run, within each cell; place cells and PETH default to none. Bonferroni and Benjamini-Hochberg across cells stay as options; the max-statistic is refused for place cells and PETH. Results name the correction.
- CaBaNA: **place maps are smoothed at a width chosen from held-out data** (`place.smooth_rule` `held_out`, the default): of 0 to 4 bins, the smallest width within one standard error of the best held-out Poisson score, used for information, stability and fields; `fixed` uses `smooth_sigma_cm` (3 cm). Smoothing spreads every visited bin, including bins below the minimum occupancy, with a kernel radius of `floor(4σ + 0.5)` bins, as the framework does. Results give the width and how it was chosen.
- CaBaNA: **place fields are tested against the shift null**: the in-field over out-of-field mean rate, on a map at `place.field_min_occupancy_s` (0.1 s), with p and corrected p per cell, reported beside the place-cell call without entering it.

## [2.27.0] - 2026-12-10

Cala's Quick Final settle reads across the whole recording: its 60 % of the pass is spread evenly over the run instead of being its first 60 %, so it reaches the end of a long recording and every session of a Joint run; the Final settle keeps its 15-minute cap. The `lookback.enabled` param is gone (the Look-back level Off is `lookback.rate` 0), View results opens runs that downloaded as a zip in Safari and Firefox, and Storage accepts fewer file types. **Results change:** runs at the Quick Final settle give different results from v2.26.0; Thorough and Standard are unchanged. Cala's params are version 12; config files, project defaults and run files of versions 10 and 11 still load, and `lookback.enabled: false` in them reads as look-back Off. No database migrations.

### Changed

- Cala: **the Quick Final settle reads across the whole recording.** Quick still reads 60 % of the Final settle's pass, now spread evenly over it instead of the first 60 % in order, so it reaches the end of a long recording and every session of a Joint run (in order, it never read the fourth session of a 4-session Joint run). On 30,000-frame sims it keeps late-born cells better (footprint r +0.004) at the same cost. The Final settle keeps its cap: at most 15 min of the recording (`settle.final.max_s`), spread evenly over it; settling the whole run instead gained nothing and took 1.6–2.7× as long. Standard and Thorough are unchanged. Results note: `tools/cala-eval/results/2026-12-10-final-settle-cap.md`.

- Storage: narrowed the accepted share file types — dropped `.pdf`, `.yaml`, `.abf`, `.rhd` and `.smr` from the "other" kind. They have no calcium-imaging use and carried parser-exploit or (for `.rhd`/`.smr`) unvalidated-content risk; every accepted type now has a content-sniff rule. See `docs/share-downstream-safe-handling.md` for how a share's bytes should be opened.

- Cala: **the `lookback.enabled` param is removed** (params version 12): the Look-back level is `lookback.rate`, and a rate of 0 is **Off**. Config files, project defaults and run files of version 10 or 11 still load; one with `lookback.enabled: false` reads as look-back Off (`lookback.rate` 0). `qc_eval --lookback 0`, `?lookback=0` and `qc-eval-legacy.json` keep their effect at rate 0. The run record no longer writes `settings.lookback`; `lookback_level`, `lookback_rate` and `lookback_ran` say what ran.

- Cala: the engine no longer computes the frame-loop hold's floor; it was unused since the hold went. Run records stop writing `work.visit_rate.schedule_params.hold_floor_ratio` (older records still hold it).

### Fixed

- Cala: **View results opens runs that downloaded as a zip** (Safari, Firefox): the export of such a run is also kept in browser storage (newest first, up to 2 GB over every project).

## [2.26.0] - 2026-12-10

Data sharing and a reorganised landing page. **Storage** (beta) shares recordings, behaviour, traces and results privately with the CaLab team: sign-in with a CAPTCHA, the server checks every share, new accounts start at 25 GB until the team approves their first share, and shares move to the lab server by themselves; Cala's Donate becomes **Share data** and the public DANDI route is gone. The landing page groups the apps by stage of analysis, with a Data sharing panel beside them, and every app header has **Back to CaLab**. Cala runs a recording on a frame-indexed schedule, so its results are the same at any speed and on any machine; **Playback speed** replaces the Speed control, a **Look-back level** sets how much Discover re-reads, every stage reads only the region always in view, Background settle is gone, and the setup page is organised by stage, with Spatial binning, a Miniscope Zero preset and a factors inspector (**Show factors**). CaDecon loads the sessions of a Cala Joint run together and fits its kernel only on each subset's valid window, with 8 subsets on every machine. **Results change:** Cala and CaDecon give different results from v2.25.0 on the same data. Cala's params are version 11; config files, project defaults and run files of version 10 still load. The database needs migrations `022`–`027` and the `share` edge function, applied by hand: the release does not apply them.

### Added

- Landing page: **apps grouped by what they do**, in three numbered sections: 1 Find cells in one-photon calcium imaging (Cala), 2 Find the underlying neural activity in cells (CaTune, tagged Manual, and CaDecon, tagged Automatic), 3 Combine neural activity with behaviour (CaBaNA). Each card shows its input → output. A green **Data sharing** panel beside the sections leads to Storage, for every step. The "How the apps fit together" panel is gone.

- Storage: **a picture and a tab icon.** The Data sharing panel on the CaLab landing page shows a neuron sending its calcium traces up to a cloud, and the Storage page has a cloud-upload icon in the browser tab.

- Cala: **the Visit rate is per 600 x 600 native-pixel field.** Discover's visit target (0.15 visits per frame) is multiplied by the native area its tiles cover over 600 x 600, so a cropped or small field gets the visits per frame its share of a full field gets (0.0375 on a 300 x 300 crop) and runs in a fraction of the time, with the same cells as the full field's run over that region, apart from some weak extra cells within about 30 px of the crop's edge. A full 600 x 600 field, binned 2 x 2 or not, is unchanged; a field with a masked rim has slightly fewer tiles and a slightly lower rate. The run record adds `work.visit_rate.area_factor` and `schedule_params.area_factor`; `work.per_frame.visit_rate` and `schedule_params.target` are the rate in force (the setting times the factor). Results note: `tools/cala-eval/results/2026-12-10-visit-rate-per-area.md`.

- Admin: **an admin of the shares project alone can review shares**. Where shares live in a Supabase project of their own, the sign-in card has a second sign-in, **Shares only**, for an admin of that project; it opens the Shares and Legacy donations tabs. Before, the dashboard needed an admin account of the community project first.

- Cala: **recordings run on a frame-indexed schedule.** Every recording now gives identical results for the same settings at any speed, Max included, and on any machine: each Discover frame gets a fixed amount of work (0.15 refinement visits, the Look-back level's rate in re-read frames), handed out and applied at fixed frames, and the run waits for late work instead of dropping it, so a slower machine takes longer instead of doing less. Discover is no longer slowed to keep its visit rate up: on this schedule slowing down adds no visits. The **Repeatable** switch is gone. A Look-back level other than Off delivers its rate exactly. The run record adds `settings.schedule`, `work.per_frame`, `work.realised.waits` and `work.realised.lookback_delivered`. Live streams are unchanged: paced by the input, work dropped when the machine falls behind.

- Cala: **a recording runs at full speed; a Playback speed under Advanced replaces the Speed control.** The Speed modes (Max, Fixed, Curve, Auto), their smart floor and the visit-rate hold are gone: on the frame-indexed schedule a recording's results do not depend on its pace, so it runs as fast as the machine goes. **Playback speed** (under **Advanced** on the setup page; `compute.playback`: **Off**, the default, or **1×**, **2×**, **4×** the recording's frame rate) paces the run to watch it as it goes; the run bar names it when set, and results and the params fingerprint are the same at any playback speed (`compute` is outside the fingerprint). Params version 11: config files, project defaults and run files of version 10 still load, without `compute.speed` and `compute.repeatable`. The run record adds `settings.playback` and drops `settings.speed_mode`, `background_settle`, `settle_cap`, the `slots` block, `work.realised.fast_max_fps_median` and the hold fields of `work.visit_rate`; `__cala.applyRunRecord` no longer applies a record's pace. The Compute tab keeps the workers and the time per frame; the Visit rate gauge is in Discover's panel (Run tab). `?debug&pacefps` still paces a run (measurement) and wins over the playback speed.

- Cala: **setup page organised by stage**. Discover, Final settle and Extract are three compact cards in one row joined by arrows, each with its own settings; a **Recording** or **Live stream** badge tells the two apart on the start page, the Data card and the run bar; a live stream's stage preview shows the Final settle and Extract it runs on its factors after the last frame. The "Work per frame" card is gone, and **Playback speed** sits under **Advanced** (the run bar names it when set, in a lighter face). The Results list shows a first-frame thumbnail, the plan step and the status of each dataset, and the run page's Discover shows the frames look-back re-read with a sparkline of re-reads per second (0–500).

- Cala: **clearer Microscope and cell size card**. It leads with the footprint as a chain of chips, **[microscope · µm per pixel] × [cell µm × spread] → footprint px**, over the fixed 4–64 px gauge; each chip goes to its setting, and an out-of-range footprint turns the gauge red and marks the chip that caused it. Below: the microscope picker with a badge for its state (**detected**, amber **assumed V4**, amber **binned frame**, **cropped frame** or **binned or cropped?**, **edited**) and the **Cell body diameter**; folded: **Fine-tune** (Footprint spread) and **Custom optics** (sensor pixel size, magnification, sensor binning, sensor width), read-only while a preset or the detected microscope gives them until **Edit optics**. Spatial binning moves to **Advanced** as **Process at half resolution (2 × 2)**; on, the chain shows the footprint after it. No setting, config key or run-record field changes.

- Cala: **Look-back level** on the setup page: **Off**, **Light**, **Standard** or **Thorough**, how much Discover re-reads for each new cell, with a short description of each (hover a level; the line under it describes the one picked). A recording defaults to **Off** and a live stream to **Standard**: after the Final settle, a recording's results with Standard equal those with Off on 10 simulated recordings and two real ones, while Standard costs about 10 % more Discover time (+0.7 GB peak memory); before the Final settle, which is what a live stream shows while it runs, Standard gives sharper footprints (most for late-born and dim cells) and cleaner separation of neighbours. A level set by the picker, a config file, a project or session layer or an applied run record wins over the default. Light, Standard and Thorough gave equivalent final results; during Discover the footprints sharpen slightly with the level. Off stops only Discover's look-back reads (`lookback.rate` 0): the Final settle still runs, and Discover's other settings are those of every level. It applies to recordings and live streams, is saved in config files as `lookback.rate` (with `lookback.enabled` on; a rate no level has runs as given and shows as Custom), and the run record has `settings.lookback_level` and `settings.lookback_rate`. `?lookback=0` holds the level at Off for every start, and `lookback.enabled` off in a config file runs as Off; before, both turned look-back and the Final settle off, and the setting could turn look-back back on.

- Cala: **Miniscope Zero microscope preset** (wireless Zero, Python480 sensor at a measured 1.6×: 3.0 µm per pixel in crop mode, point-spread σ 2.57 µm from the measured 6.05 µm FWHM). The preset sets Sensor binning to 1, so a 200 × 200 px crop is never read as 4 × 4 binned of the 808 px sensor. A recording saved 2 × 2 subsampled (Sensor binning 2, 6 µm per pixel, cells under 3 px) and 2 × 2 Spatial binning on a crop-mode recording are refused, and the refusal now names a sensor binning as the cause when it is one. The Zero is picked by hand: the public recordings carry no `metaData.json`. Results note: `tools/cala-eval/results/2026-12-06-miniscope-zero-crop.md`.
- Cala: **Spatial binning** (Microscope and cell size card, under the footprint gauge): **2 × 2** averages each 2 × 2 block of pixels as the frames are read, so every stage (Discover, the settles, factors, Extract) works on a quarter of the pixels: about 2–2.6× faster end to end and 2–3× less memory on simulated Miniscope V4 recordings, with event heights unbiased and a small recall cost on 5 px cells. Lengths in µm keep their meaning (in pixels they halve), and the slow-loop tile and margin halve so a tile covers the same tissue. It is offered when the binned footprint stays at least 4 px wide and the point-spread σ at least 0.6 px (measured down to 5 px footprints); a recording already 2 × 2 subsampled at acquisition with its microscope picked has no room for it. Exports are on the binned grid, with `meta_json.spatial_binning` and the recording's `recorded_width` / `recorded_height`; the run record has `settings.spatial_binning`. A seed from a run on another grid is refused. `qc_eval --spatial-binning 2` runs the same path. Results note: `tools/cala-eval/results/2026-12-05-binning-option.md`.
- All apps: **Back to CaLab** at the right of every header goes to the CaLab landing page (the one beside the app on calab.miniscope.org, its dev site and GitHub Pages; calab.miniscope.org when the app runs on its own, as under `npm run dev`).
- All apps: the app's name in the header goes back to the app's start with what is loaded kept: CaTune and CaDecon open the import at its dimension step with the data loaded and the sampling rate filled in (CaTune keeps the tuned parameters; CaDecon clears the run), Cala's run and result pages go back to the project's setup page, CaBaNA goes back to the project page, Admin to the overview.
- All apps: leaving when something could be lost asks first: "Leave this page? Unsaved results and any work in progress will be lost." This covers Back to CaLab, the app's name, Change Data, Start Over, Cala's Back to setup and Open another folder, CaBaNA's Close project, and closing or reloading the tab. Something could be lost while a CaDecon run (also paused), a Cala run (from its start until its result is exported or written into the project, Extract included), a Cala export or data donation upload, or a CaBaNA analysis is going, and while results are not kept: CaTune parameters changed since the last export, bridge send or submission; a finished CaDecon run not saved to the project, downloaded or sent to the bridge; a CaBaNA run not saved, or imported behaviour not saved.
- Cala's start and project pages, CaBaNA and Admin show the CaLab version under the app's name, as CaTune and CaDecon do.
- Cala: **Show factors**, a factors inspector in the saved-result viewer (Result tab, Advanced), for the curious and for debugging the factor route. It shows the compress input (kept for one frame in 300), the frame rebuilt from the factors, their difference over Discover's noise on a fixed ±3σ scale, a leftover-structure map of where the rank cut dropped signal, the two offset 64 px tile grids shaded by rank or explained variance, a window timeline, and a clicked tile's spectrum and components. It opens for the newest run of the page that ran it, while its factors are still in the browser; otherwise the toggle is off and says why. Factor runs keep those input frames and each session's noise map beside the factors (about 7 % more browser storage than the factors).
- Cala: the factors inspector (**Show factors**) plays the session: **Play** / **Pause** at a set speed in frames per second (the recording's rate by default, with its multiple of real time), looping in the session if **Loop the session** is on; Raw and Difference play the frames with a raw view only (one in 300), Leftover does not play. Black and white levels for Raw and Rebuilt, and the range of Difference, can be typed beside the colour bar; they start at the export's fixed range and ±3σ, and a button puts those back (no automatic contrast). Scrubbing across a window boundary no longer flashes: the last frame stays up until the next window is read, and the next window is read ahead. The inspector keeps a fixed height in the field of view, so the page no longer scrolls as views or the clicked tile change.
- Cala: the factors inspector's **Raw** is the frame read again from the recording and preprocessed as the Final settle reads the file, so Raw and Difference exist on every frame and **Play** steps through every frame in all three frame views. A line above the grid controls gives how far Raw is from the compressor's input at the frames the run kept (in σ of Discover's noise; its **?** adds the 99th percentile and whether they line up); Raw applies the corrections as they stand at the end of the run. A run without look-back, a live stream or a recording that no longer reads falls back to the kept frames (one in 300), and the line says why.
- Cala: the factors inspector (**Show factors**) opens a clicked tile's components in the right column: the spectrum with the rank cut, then one row per kept component with its share of the tile's energy, its spatial component, its time course over the window with the frame on screen, and its lag-1 autocorrelation against the keep rule's cut. A clicked row tints that component over the tile on the image.
- Cala: the factors inspector's image zooms and pans like the field of view (scroll, **-**, **+**, **Fit**, **1:1**, drag), in every view and during play; clicking still picks the tile under the pointer.
- Cala: the factors inspector's **Leftover** view starts on ±0.5 instead of ±3 (on a real recording it sits near 0, 99th percentile about 0.2), its range can be set by hand like Difference's, the legend gives the window's minimum, median and 99th percentile, and pixels missing in some frame of the window (the motion edge) or constant over it (outside the lens) are shown as no data instead of −1.
- Cala: a Joint run of several sessions settles on the factors Discover wrote, as single recordings do (the GPU route by default; `?factors=file` is the CPU route and `?factors=0` re-reads the files); every session's Extract reads its file (see Fixed). The factor files take about 3 GB of browser storage on a real 4-session recording. The settle falls back to the files as a whole, never per session (no storage, no WebGPU, a session of one frame), and each session's export says why. Results note: `tools/cala-eval/results/2026-12-04-joint-factors-verdict.md`.
- Cala: a recording's factor run first checks that its factors fit in the browser's storage; if not, its Final settle reads the file from the start and the export says why.
- Cala: exports written by a project run carry the same notes on what the Final settle and Extract read as the Export menu's.
- CaDecon: **loads the sessions of a Cala Joint run together.** The project panel shows one card per Joint run with a tick box per session; **Load N sessions together** runs them as one CaDecon run with one kernel, one spike size per cell over all its sessions, and subsets that never cross a session (a per-session count, scaled by session length, at least 3). The cells are those that pass Cala's QC in any of the sessions; a cell's sessions where it fails QC stay out of the kernel fit but are still solved. The load is refused when the sessions' cell ids, maximum spikes per frame or frame rates (beyond 1 %) differ, or the traces exceed 1 GiB. **Save to project** writes one activity file per stream under one run; the run file records each session's span, subsets and a per-session kernel check that flags a session beyond 3 standard errors. The raster and trace views mark session boundaries. Loading one stream works as before, with identical results. Subset Configuration gains a **Seed** field (the subset placement seed, 42 by default), and the header shows the frame rate to two decimals.
- CaDecon: **a Sessions tab and session views for sessions loaded together.** The Sessions tab shows, per session, its activity, its own tau decay against the pooled kernel with the per-session check (⚑ beyond 3 standard errors), its alpha ratio and its QC count, all on fixed axes, and tau decay by session start time. A strip of session blocks sits above the raster, QC-failing (cell, session) tiles are darkened, the Kernel Shape panel shows one median kernel per session, and the Trace Inspector shows the cell's spike size, the session that set it and its alpha by session. Loading one stream looks as before. Cala and CaDecon draw session boundaries the same way.
- CaDecon: `activity_fit`, the continuous fit before counting, is exported next to the counts (bridge array `cadecon/activity_fit`, ZIP `activity_fit.npy|.mat`, Python `CaDeconResult.activity_fit`). Per frame it is the final pass's relaxed solution over the cell's picked spike size, `max(x, 0) / a`; zero in the edge zones; one unknown scale per cell, not spikes/s. No file and `None` in Python when the run has no fit. `CaDeconResult` now has 9 fields, so code that unpacks it into 8 names needs a ninth.

### Fixed

- Cala: with **spatial binning** 2 × 2 on, the setup page's Field of view (µm), the Microscope tile's µm per pixel, the scale bar and the footprint circle on the first frame were twice too large: they used the binned pixel on the recording's own pixels. They use the recording's pixel.
- Cala: a run with **Find new cells** off and no seed, or a recording too short to reach the slow loop (under 50 frames), no longer waits forever for its final library: it ends with no cells, as a run that found none, and writes its export.
- Cala: a short recording (a few hundred frames, read faster than the visit workers first answer) no longer ends Discover with no cells and writes no export ("no cells were found"). Discover's end now waits for its visits out and spends the visit credit its frames banked before the Final settle freezes the cell set.
- Cala: Discover fits each tile's local background to the pixels inside the field-of-view mask. Where the mask cut a tile (the lens rim, a drawn mask), the background was also pulled towards the zeros outside it. On simulated motion recordings the change is neutral for the whole frame. Results note: `tools/cala-eval/results/2026-12-08-always-valid-crop.md`.
- Cala: **spatial binning keeps the block mean's fraction.** Binned frames were rounded back to the recording's sample type (whole grey levels), which added about 1/12 grey level² of rounding noise to every binned pixel; they now stay in floating point. Unbinned runs are unchanged. Results note: `tools/cala-eval/results/2026-12-07-binning-precision.md`.
- Cala: the factors of a **16-bit recording** no longer clip: they stored frames on the 8-bit range (±512 grey levels), so the bright part of large events was cut off in what the Final settle on factors read. The range now follows the recording's bit depth (±131068 grey levels at 16 bits); 8-bit recordings are unchanged. Results note: `tools/cala-eval/results/2026-12-07-factors-16bit-range.md`.
- Cala: **Extract reads the file for recordings and Joint runs, never the factors.** Traces that Extract solved on the factors scaled a cell's weak events down in windows where that cell had no large event, to about 35–50 % of their size when solved on the file, and many fell below detection; small events in active windows kept 81–86 %. Total trace error did not change, because fast noise was traded for slow error. Recordings have extracted on the factors by default on a GPU since v2.24.0, so **traces exported by v2.24.0 and later carry this bias**: run the recording again in this version to get unbiased traces. The Final settle still reads the factors (they stay until the next run for **Show factors**), so a storage-check failure or a factor gap affects only the settle; a live stream, which has no file, still settles and extracts on its factors. Extract's stage record says `source: "file"` and why (`source_reason`). Extract takes longer, since it reads the recording again. Results notes: `tools/cala-eval/results/2026-12-04-factor-trace-error.md` and `tools/cala-eval/results/2026-12-05-factor-footprint-retention.md`.
- CaDecon: the run record (`calab-run.json`), the activity export metadata and `results.json` now report the kernel the final pass solved with (the median shape of the last iterates). `tau_rise` and `tau_decay` used to be those of the last iteration, which differ slightly; files saved before this fix hold the last iteration's values.

### Changed

- Cala: **`lookback.enabled` off only stops Discover's look-back reads.** A config file with `lookback.enabled: false`, or `?lookback=0`, runs as the Look-back level **Off** (rate 0): the Final settle still runs, with the cluster replay and merge guard of every level. Before, on a recording it also skipped the Final settle and ran Discover without the cluster replay and merge guard, and a live stream on factors ran its Final settle with the replay options of `settle.on_factors`; results of runs set that way change. It reads as Off over either default (Off for a recording, Standard for a live stream), and a recording's default Off runs the same path. Only a run that cannot have look-back (an Apply run, a seeded run without Find new cells, a live stream with `?factors=0`) still runs without it.
- Cala: **a live stream's Discover runs look-back.** It re-reads past frames as a recording does on the factor route: closed windows rebuilt from the factors the stream compresses, the open window from the compressor's frames. Look-back runs behind the stream and never holds frame intake; if the factors are given up it stops for the rest of the stream, and the Final settle on the factors still runs. Before, a stream had no look-back during Discover. A stream with `?factors=0` still has none.
- Cala: **Discover's look-back reads the factors, and Background settle is gone from the run.** On the factor route (a recording's default) look-back re-reads frames rebuilt from the compressed factor windows, and frames of the window still open from the compressor's quantized frames, instead of the file; if the factors are given up it reads the file from then on, and the run record says why (`work.realised.lookback_source`). The look-back default is 1 re-read frame per Discover frame (it was 2). Background settle no longer runs (its control is gone from the Speed block; the run record keeps `background_settle: "off"`), which shortens Discover on the simulated recordings by about a fifth (421 s to 330 s in qc_eval) with the same cells found. Results note: `tools/cala-eval/results/2026-12-09-lookback-on-factors.md`.
- Cala: **every stage reads only the region always in view.** Motion correction moves the field of view over the tissue, so near its edge a pixel had data in some frames and not in others. cala now keeps the pixels that held data in every frame so far (they only shrink, mostly early; about 95 % of the field of view on simulated Miniscope V4 recordings) and treats the rest like the outside of the lens: footprints stop at its edge, a cell whose centre leaves it is removed, and Extract solves every frame inside the final region. A thin white line shows it over the motion-corrected views, a saved result's images and the factors inspector. Exports add `keep_mask` and `meta_json.keep` (format unchanged); the run record has a `keep` block. On simulated motion recordings recall is the same or better (better within 16 px of the edge). Results note: `tools/cala-eval/results/2026-12-08-always-valid-crop.md`.
- Storage and Cala's Share data: **shares move to the lab server by themselves.** The lab server pulls every finished share, reviewed or not, checks each file against its size and SHA-256 (as it downloads and again read back from disk), and only then is the share deleted from the upload storage (R2), which now holds a share only on the way: its cap is 1 TB at a time instead of 3 TB in total. A share that is not reviewed yet waits in a separate `unreviewed` folder on the lab server; approving it files it with the reviewed shares, rejecting or deleting it removes every copy. The lab server leaves a share in R2 when its disk would fall below 50 GB free, and the review email warns when shares have waited more than a day for their pull. The Admin panel shows where each share's files are; a share can be downloaded there only until it is pulled. The Storage page says that a first share is at most 25 GB and to start with something small.
- Storage and Cala's Share data: **new accounts start small.** An account has 25 GB of storage and one share at a time until the CaLab team has approved its first share; then the full 500 GB and 3 shares at a time. The Storage page and Cala's Share panel say so, and a share that does not fit is refused before hashing. All accounts without an approved share together hold at most 250 GB, so throwaway accounts cannot fill CaLab storage. Signing in to share can ask for a Cloudflare Turnstile check ("I am not a robot"), and the CaLab team gets an email when storage passes 50 % and 80 %.
- Storage and Cala's Share data: **the server checks every share itself.** The form's fields are validated on the server against a fixed list (a share with raw imaging needs indicator, species, brain region, scope and frame rate), and when an upload finishes the start of every file is read: a file whose content does not match its extension (for example a `.avi` that is not an AVI video, or a password-protected `.zip`) is refused with a message naming the file. Sharing needs a real sign-in in every case, and the sharing backend no longer accepts calls from pages served on localhost (developers: use the Storage page's fixture mode, see `apps/storage/README.md`). The lab backup job sends only its ingest token; migrations `025` and `026` are applied by hand in the sharing project.
- Storage: **share data privately with the CaLab team.** A new Storage page (calab.miniscope.org/storage) takes raw imaging, behavior (position, speed, head direction, pose keypoints, behavior labels or syllables, trial events) and analyzed data; each login has 500 GB, uploads are reviewed and kept in CaLab storage, and nothing is published. Sharing needs a sign-in and agreeing to the CaLab Data Sharing Terms (v2: you keep copyright and give the CaLab team a private, non-exclusive license; nothing is shared outside the team without your permission; credit in acknowledgments and a Data contributors page; deletion on request ends the license), shown folded under their own required checkbox.
- Cala: Donate is now Share data, using CaLab storage.
- Cala: **Extract is faster**: the trace solve runs in a worker of its own while the trace worker keeps the background and noise map, a second front worker reads and preprocesses every other batch, and Extract makes no preview images (it shows no frames). The traces are the same bit for bit. On a real 4-session Joint run Extract took 109 s instead of 187 s (1.7×), on one 10-min session 28 s instead of 44 s (1.6×); the two workers add about 170 MB during Extract only. Results notes: `tools/cala-eval/results/2026-12-07-extract-solver-worker.md`, `tools/cala-eval/results/2026-12-07-extract-two-front-workers.md`.
- Cala: motion correction without WebGPU (the WASM fallback) is about a quarter faster: the 3 × 3 median of the registration prefilter now runs vectorized, about 5.1 → 3.7 ms per frame on a 600 × 600 recording. Results are unchanged. Results note: `tools/cala-eval/results/2026-12-07-median-wasm.md`.
- Cala: hot-pixel repair no longer takes the peaks of small cells for sensor defects. A pixel counts as hot or cold only if it stands out more than light through the microscope's optics can (the point-spread σ the run already uses), so cells a few pixels wide keep their brightest pixel. Results change: fewer pixels are repaired, small cells' traces are less noisy, and a few very faint defects (a few grey levels) are no longer repaired. The run record names the test (`tunables.hotPixels.test`). Results note: `tools/cala-eval/results/2026-12-05-hot-pixel-psf-default.md`.
- CaDecon (web app): the kernel is fit only on each subset's valid window, the frames the counted events fully explain (`kernel_est::estimate_free_kernel_valid`, WASM `indeca_estimate_kernel_valid`). Since #269 the trace jobs leave the first and last 2 tau_d of each subset uncounted, and the kernel fit absorbed that calcium, so the kernel lengthened on shorter subsets (half recordings, more subsets): up to 1.8x on real 1p data. Split-half kernels on the MiniXL recordings are now as stable as the September build on 6 of 7, and K = 8 vs K = 2 agree to 0.88-1.15. A subset whose windows leave fewer valid frames than kernel lags falls back to the plain fit and is counted in the iteration snapshot (`validWindowFallbacks`). The edge padding is one helper (`threshold::edge_pad`) shared by the trace jobs and the kernel fit. Counts and the final pass are unchanged; the Python bindings keep the plain fit.
- CaDecon: the default number of subsets is 8 on every machine; it used to be one per solver worker, so the same data gave a different kernel on machines with different core counts (#448). The run's subset count is now in `results.json` and the Python result metadata (`num_subsets`).

- calab.miniscope.org and dev.calab.miniscope.org: app URLs are case-insensitive (`/cabana/` redirects to `/CaBaNA/`, also for versioned URLs).
- Cala: a recording whose frame count is one more than a multiple of the factor window (600 frames) keeps its Final settle on the factors. Its last two windows are 599 and 2 frames; before, its last frame was left out of the factors and the settle re-read the file.
- Cala: Discover with factors on (a recording's default) spends about 0.12–0.15 ms less per 600 x 600 frame on its slowest stage: the field-of-view images are taken from the frames the back half already holds, and the frames for the compressor are written into reused buffers. Results are unchanged.

### Removed

- Cala: **Background settle**, with its settle governor, its cap and its readouts (the Run tab's Background settle row, the hatched work kind, the governor's speed sentence). It was off for every run, so results do not change. `settle.background.cap` leaves the params (layout version 10; a config file of version 9 is refused, as for every layout change). The run record keeps `settings.background_settle` and `settings.settle_cap`, always `off`, and drops the fields only it wrote (`work.cap`, `work.cap_changes`, `work.governor`, the governor's and dose fields of `work.realised`, `settings.settle_yield_frames`, `settings.need_first`); a pool started with Discover (`?debug&lbpoolmax`) is `started_for: "discover"`. `?csettle`, `?csrate` and `?needfirst` are still recorded and change nothing. A speed curve's steps shorter than 20 s are merged as before, without the extra margin for the Background settle's ramp, so a step between 20 s and about 20 s plus twice that ramp is kept where it was merged. The engine's concurrent settle stays for `qc_eval --csettle`; the app's `settleTake`/`observeSettle` bindings go.
- Cala: the **public on DANDI** option of data donation. Every shared recording is now CaLab only: the form has no sharing choice and no animal and session fields, the start page no longer has **Browse shared recordings**, the admin Donations view has no Sharing column, and the `donation` edge function drops `ingest_published` (it still accepts and ignores the DANDI fields older cala versions send, refusing a public choice). `python/scripts/donation_to_nwb.py` and the `nwb` Python extra are gone. The database columns of migration 021 stay, unused.
- Cala: three settings the app never applied: `export.pass_qc_only` (the Export menu chooses the QC filter), `factors.mode` (the factor run plan decides it) and `compute.settle_pool` (sized from the machine). The params layout is version 7; config files, project defaults and run records of version 6 are refused, as for any other version.
- Cala: the **History review** (Advanced › Factors, `factors.history_review`, off by default) and its `?review` URL flag, with its workers, its Compute tab row and its Review worker squares. On simulated recordings its candidates were real cells, but ones Discover found later anyway: the final cells did not change beyond run-to-run noise (results note: `tools/cala-eval/results/2026-12-01-history-review-quality.md`). The params layout is version 8; config files, project defaults and run records of version 7 are refused, as for any other version.
- Cala: Discover no longer deletes a cell for being silent (the **Probation** setting, `discover.probation_s`, 240 s: a cell without a single event in that time after it was found was deleted). A cell now leaves the library only on evidence against it: failed keep tests or a merge. Quiet cells, including cells quiet through a whole session of a Joint run, keep their footprint and id. Every merge marks the merged-away cell's spot as a deletion does (before, only for cells younger than the probation time). On simulated recordings the cells and traces are unchanged within run-to-run noise. The params layout is version 9; config files, project defaults and run records of version 8 are refused, as for any other version. Results note: `tools/cala-eval/results/2026-12-08-no-silent-delete.md`.

## [py/v0.7.0] - 2026-12-02

Python package `calab` `py/v0.7.0`, released with `v2.25.0`: it reads and writes what the v2.25.0 apps do. The changes are listed under 2.25.0 (For developers and evaluation, the Python line).

### Added

- `calab.project` (version 2 project, run and index files), the `calab.io` readers (Cala export format 10, CaDecon `cadecon-activity.npz`, `calab-behavior` version 2), `calab.behavior.write` and `register`, and `calab.cabana` (place cells, auROC, PETH and behaviour preprocessing through the same Rust core as the browser, with identical p-values), plus the `calab cabana place <project> <session>` command. (#693, #696, #698, #699, #700, #707)

### Changed

- **Breaking:** one wheel holds both Rust crates (`crates/pyext`); the solver moved from `calab._solver` to `calab._native._solver`. Files of other format versions are refused. (#693, #700)

## [2.25.0] - 2026-12-02

The CaBaNA beta. CaBaNA opens an animal project made by Cala and CaDecon and finds place cells, cells that tell behaviour states apart (auROC) and responses to events (PETH), each tested against time shifts of the cell's own activity, in a guided flow from checking the data to analysis cards and results; **Try example data** runs it on a simulated animal with no files at all. Cala gains a **History review** setting (off by default), an example recording opened straight from the web, motion correction that holds still on frames with nothing to register, and export format 10, which carries each frame's time and the pixel size. CaDecon opens a Cala project and saves its results into it, and behaviour is the `calab-behavior` format version 2. **Breaking:** the project files, config files and presets are version 2 and settings are never migrated, so a project made by v2.24.0 opens read-only (**Start fresh...** sets it aside) and its config files are refused; Cala exports of format 9 and older, and `calab-behavior` version 1, are not read. The Python package `calab` gains `calab.project`, the `calab.io` readers, `calab.behavior` and `calab.cabana`, in one wheel that holds both Rust crates (the solver moves to `calab._native._solver`); these ship as `py/v0.7.0`. The database needs no migration.

### Added

- CaBaNA: **a guided flow from an animal project to its analyses, listed as a beta.** **Open animal folder** (or **Try example data**) shows a sidebar with the project's session table and four steps for the open session, each with a status line. The session table resolves each session's inputs: the neural activity (CaDecon activity, else Cala traces), the footprints and the behaviour; inputs made from a replaced Cala result are marked stale and ones that cannot be matched are blocked. **Data setup** shows the inputs and the **Experimental setup** pop-up, and imports a session's behaviour from its CSV files (recognised by their headers) or from NumPy arrays (`.npy`, `.npz`) mapped to roles (position, times or a sample rate, labels, epochs, markers), with the position units and the clock asked every time and never defaulted. **Data visualization** shows the footprints with Cala's QC labels, the arena path (scale, origin and outline set by clicking) and a timeline of cells, position, speed, epochs and markers on one time window; its value ranges are fixed and change only when you press **Fit**. Pills open the **Position checks** (lost samples, gaps, jumps, speed outliers, dropped camera frames), **Position preprocessing** (gap filling, smoothing and speed as a draft with a live preview until **Apply**) and behaviour timing, and **Changes** lists and reverts every setting changed over the project's. Settings are project-wide: config files save and load, and **Save as project defaults** writes them into a writable project. (#688, #692, #710, #714)
- CaBaNA: **analysis cards and results.** The **Analysis** step has one card per analysis (Place cells, auROC, PETH): the inputs it reads, whether it can run and why not, and its last run. **Configure** opens its settings with units, ranges, a summary per section and a "changes the test" mark, as a draft until **Save**. **Quick look** runs with 50 shuffles, labelled and never saved; **Run** runs in a worker with progress and Cancel; **Run selected** runs the ticked cards one after another. The **Results** step lists each analysis's latest run as **Current** or **Needs rerun** (with what changed). The **Results window** shows one run: its headline and warnings, a **Plot** list of its figures (each with **Expand**, SVG, PNG and CSV export and a "How to read this plot" note), its tables (filter, sort, copy, download), the run record, a sortable cell list, and **Apply settings to new run** (after a confirmation). **Save run into the project** writes a `cabana` run of the animal folder (a zip where the folder cannot be written) that the session lists and reopens, with the seed, the shuffles, the null-plan hashes, the analysis id and the warnings. (#696, #707, #712, #714)
- CaBaNA: **place cells.** A cell is a place cell when both its spatial information and the stability of its map between the session's halves beat circular shifts of its own activity (1,000 by default), each corrected across cells (Benjamini-Hochberg by default, or Bonferroni); "Information only" stays a setting, with a warning that it is miscalibrated for cells that fire mostly at rest. Maps use 3 cm bins (`preprocess.grid.bin_cm`) smoothed at 3 cm, and negative activity samples count as 0, with the count kept in the run. Results: the counts and every cell's information against its stability, a gallery of rate maps, all on one fixed colour range (the highest peak among the place cells unless you type another; each map's own peak printed under it), and a cell inspector with the whole-session and half maps, the path with the cell's active frames, its p-values and its place fields. Exports: the cells and the place fields as CSV, the results as `cabana-results.npz`. The tutorial **Open field to place cells** walks through it. Calibration and power on simulated sessions: `tools/cabana-eval/results/2026-12-01-place-cells.md`. (#689, #696, #712, #714)
- CaBaNA: **auROC of behaviour states.** Choose the states (the labels of an epoch set or the values of a label column), compare each against the rest and chosen pairs, and get each cell's auROC, its p-value against the shift null and a corrected call (higher, lower, neither), with exact rank counts. Every comparison reports its **speed confound** (the distance between its two groups' speeds) and offers a comparison within speed bands (`auroc.speed_strata`), and a time bin (`auroc.time_bin_s`) sums activity before the test, as calcium traces under a confound need. Overlapping states are kept, left out or refused (`auroc.overlap`). Results: the counts per comparison, the auROC distribution, the auROC of every cell in every comparison, and a cell's activity split by state; exports as CSV and `cabana-auroc.npz`. Calibration: `tools/cabana-eval/results/2026-12-01-auroc.md`. (#699, #707, #714)
- CaBaNA: **responses to events (PETH).** Events come from markers, epoch onsets or offsets, or label onsets or offsets, on any clock of the behaviour. Configure's events table shows every label of the chosen set with how many events a run would analyse and drop and why (outside the recording, a window past an edge, overlapping the previous event's window), and a timeline of the events. Each cell's response (response window minus baseline window, studentised across events) is tested against the shift null, excited, inhibited or two-sided, with the curve and its standard error, a pointwise null band, a simultaneous band and the latency in seconds. Results: the population heat map sorted by response (orange above and purple below baseline, on a fixed, stated range), the responsive cells with their latency, and each cell's curve and per-event activity; exports as CSV and `cabana-peth.npz`. Calibration: `tools/cabana-eval/results/2026-12-01-peth.md`. (#698, #707, #709, #714)
- CaBaNA: **warnings where the p-values need care.** The auROC and PETH cards warn for sessions shorter than `inference.short_session_s` (600 s), where the shift null runs low and BH can find cells that are not there, worst for calcium traces; PETH also warns for strictly periodic events and for a baseline set apart from the response window. The measured false-positive rates by session length are in the Python README (`tools/cabana-eval/results/2026-12-01-shift-null-bursts.md`, `2026-12-01-calibrated-p.md`). (#701, #706, #707)
- CaBaNA: **built-in example data.** **Try example data** on Getting started and the Project page generates a simulated animal in the page (nothing is downloaded): two 10-minute sessions with place, tone-responsive and centre-preferring cells, in five versions that each plant one problem the app shows (a tuned open field, poor tracking, camera clock drift, a tone after the session, no position). An example lives in memory, marked "Example project, not saved", until **Save a copy to a folder** writes it with its runs and settings (a zip where the browser has no folder picker). `npm run example-project -w apps/cabana -- <outdir> [minutes]` writes the tuned animal as a real folder. (#707, #716)
- Behaviour: **the `calab-behavior` format, version 2.** A session's behaviour is two files: `calab-behavior.json` (metadata, clocks, geometry, epochs, markers, labels) and `calab-behavior.npz` with the per-sample arrays, bound by its hash. It holds positions in px and cm, pose (keypoints with confidence and the skeleton), the arena outline and zones in cm with their calibration, named clocks with an explicit sync to the neural clock, per-series provenance, onset and emit times, and an `individuals` axis; a behaviour-only artifact is valid. CaBaNA writes it as a `behavior` run of the project. **Version 1 artifacts, written only by development builds, are not read**: import the behaviour again. (#688, #700)
- CaDecon: **opens an animal project made by Cala.** **Open animal folder** lists the sessions and streams with Cala's current result; **Load traces** loads a stream's traces with their Cala cell ids and frame rate, by default only the cells that pass Cala's QC (as Cala's own CaDecon export does; untick **Load only the cells that pass cala's QC** for all). Where the browser may write the folder, the run file is written when the run starts (`running`) and updated when it ends (`finished` or `stopped`, with the reason); a run left `running` by a closed page reads as interrupted. **Save to project** writes the activity (`cadecon-activity.npz`, with cell ids, per-cell alpha, baseline and PVE, frame times and the skip reasons) and the run file linked to the Cala run, or downloads them as a zip. A result made from a Cala result that has since been replaced is marked. Opening a loose file and the results zip work as before. (#690, #694)
- Cala: **a History review setting** (Advanced, off by default). Every 8 factor windows, and once more before the Final settle, the run looks back over the last 10 minutes of its compressed recording for cells Discover missed; they join on probation. It reads the default factors (in v2.24.0 it needed `?compress&review` and turned the factor default off), keeps nothing between reviews (about 0.4 GB above a run without it, for any recording length), and splits each review over several workers. On simulated recordings its candidates are real cells, but mostly ones Discover finds later anyway, so it stays off by default. Results notes: `tools/cala-eval/results/2026-11-30-history-review-offset-grids.md`, `2026-11-30-final-history-review.md`, `2026-12-01-history-review-quality.md`, `2026-12-01-review-scan-lanczos.md`. (#660, #667, #695)
- Cala: **an example recording to try without data.** Where the start page shows **Open the example recording**, a UCLA Miniscope V4 recording of mouse CA1 (CC0) opens from the web and runs like a folder of your own, with every byte range fetched by HTTP `Range` requests as the run needs it; its results download as zips. While any recording opens, the preview shows how many of its video files are open, and a hosted one also the megabytes downloaded and the rate. A deployment sets the folder with `VITE_CALA_EXAMPLE_URL`; `apps/cala/scripts/example-manifest.mjs` prepares one and `range-server.mjs` serves one locally (`apps/cala/README.md`). (#661)
- Cala: **behaviour cameras are registered in the project.** Opening an animal folder records each session's behaviour camera (for example `BehavCam_0`) as a `behavior-camera` stream of its session, for other apps. Cala never runs them, and they are not rows of the table. (#690)
- Cala: **a `timeStamps.csv` that does not match the frames is a warning on the setup page.** When its rows differ from the video's frames (usually dropped frames), the Data card says so, the warning says the export's frame times then come from the frame rate, and the run record's `input.frame_times_fallback` gives the counts. (#694)

### Changed

- Cala: **the export is format version 10, and carries each frame's time and the pixel size.** `frame_times_s` holds every frame's time in seconds on the session clock, as recorded in `timeStamps.csv` (the clock a behaviour camera of the same session uses), or frame index ÷ frame rate when the session has no time per frame; `um_per_pixel` holds the µm per pixel and whether it came from the optics or the assumed Miniscope V4. **Exports of format 9 and older are not read** (View results, Load config and Start from footprints of a past run refuse them): run those sessions again. Every CaLab app reads Cala's results through one reader (`openCalaExport` in `@calab/io`). (#690)
- **The CaLab project files are version 2, shared by every app, and settings are never migrated.** One project model holds every app's runs: link roles for CaDecon and CaBaNA runs, results that cover a stream, a session, several sessions or the project, behaviour cameras as streams and behaviour files on sessions, and a current result per app and target. **Breaking:** files of any other version are refused, never migrated. A Cala project made by v2.24.0 opens read-only; **Start fresh...** (after a confirmation) sets its `calab-project/` folder aside as `calab-project-v<version>-<time>` and starts a new one, deleting nothing. Config files and presets must say `"version": 2`, and config files, presets, project defaults and run files must be at the current `params_version` (Cala: 6); other versions are refused, or, for project defaults, named and not used. The model is described in `packages/project/README.md`. (#681, #690)

### Fixed

- Cala: **the Final settle on factors no longer hangs in Safari.** Safari copies a WASM worker's whole memory each time it grows, and the engine grew it in small steps, so the first factor window of the Final settle took minutes and could time out at 0 %. The engine now grows its memory by at least an eighth at a time, which also makes Discover and Extract several times faster in Safari; Chrome is unchanged. The reported WASM memory can read up to an eighth higher than the bytes in use. Results note: `tools/cala-eval/results/2026-12-01-safari-heap-growth.md`. (#702)
- Cala: **no stall at 2 fps on machines with few CPU threads.** With 5 threads or fewer, Cala started no visit workers, and the speed governor slowed Discover to its 2 fps floor partway through a recording. Cala always starts at least one visit worker; `?visits=0` still runs without. (#677)
- Cala: **the Final settle covers the whole recording on a busy machine.** When Discover skipped the last batches for the slow loop, the Final settle stopped at the last batch the slow loop saw, so the footprints settled on less of the recording. It settles every frame Discover read, on factors and on the file, and `final_settle.recording_frames` in the run record is that count. (#691)
- Cala: **motion correction holds still on frames with nothing to register.** Where the registration region has no structure common to its frames (a small lit area of noise on a smooth glow), the shift followed the noise, tens of pixels from frame to frame. A frame's shift is taken from its correlation peak only when noise alone would rarely produce a peak that high (**Chance-peak probability**, Advanced, default 1e-6); otherwise the frame keeps the previous frame's shift and stays out of the registration template. Recordings with registrable structure are unchanged; a region of very blurred cells can still wander. The **History** tab's Motion group shows the share of **held** frames as its own series (`motion_held` in the export's History bins), apart from **Frames flagged**. Results notes: `tools/cala-eval/results/2026-12-01-motion-static.md`, `2026-12-01-motion-precision.md`. (#679, #697)
- Cala: **no shift is larger than Largest shift.** The search was centred on the previous frame's shift, so shifts could reach about twice the setting; they are bounded by it, measured from the first registration template. (#679)
- Cala: **settings the engine refuses are refused on the setup page and in config files.** The **Field-of-view threshold** accepted 0 and 1, and the run then failed at start; it needs a value above 0 and below 1, with a message in the form and when a config file is loaded. Two internal settings (`discover.support_alpha`, `discover.cluster.rho_min`) had the same open interval, and the **Frame rate override** (`time.fps_override`) starts at 4 Hz, the lowest rate the QC can run at. (#678)

### For developers and evaluation

- Rust: `crates/numerics` (`calab-numerics`) holds the QR, Jacobi eigensolver and ridge Cholesky moved from `crates/cala`, a counter-based Philox-4x32-10 generator with keyed permutations, and a type-7 quantile with a stated NaN contract. `crates/cabana` (`calab-cabana`) holds CaBaNA's core: behaviour preprocessing and position checks, the streaming shift-null engine, place cells, auROC and PETH (`pethEventPlan` included), the simulators, and `CabanaParams` with its JSON Schema (`crates/cabana/schema/cabana-params.schema.json`), compiled to WASM for the app (`apps/cabana/src/lib/cabana-wasm.ts` is its only import) and to the Python extension. Browser, Python and native Rust give bit-identical p-values for the same data, parameters and seed. (#680, #688, #689, #698, #699, #709, #714)
- Python (shipped as `py/v0.7.0`): `calab.project` reads the version 2 project, run and index files and finds a stream's or session's current result; `calab.io` reads a Cala export (format 10), a CaDecon `cadecon-activity.npz` and a `calab-behavior` artifact; `calab.behavior.write` and `register` write and file one from numpy arrays; `calab.cabana` runs place cells, auROC and PETH and behaviour preprocessing through the same Rust core (`analyze_session`, `analyze_auroc_session`, `analyze_peth_session` re-run an app run with identical p-values, checked in `python/tests/test_cabana_app_run.py`), and `calab cabana place <project> <session>` writes a place-cell run into the project. Files of other versions are refused. One wheel holds both Rust crates (`crates/pyext`, pyo3 0.30). **Breaking:** the solver moved from `calab._solver` to `calab._native._solver`. (#693, #696, #698, #699, #700, #707)
- Shared TS: `@calab/project` holds the whole version 2 project model (project, run and index files, `calab-config`, cell-match files, folder I/O, `MemoryDir` for in-memory projects, and a cohort file designed for statistics across animals, `calab-cohort.json`, not used yet); each app registers its params, plan-step kinds and artifacts. `@calab/io` has `openCalaExport`, `buildCalaExport`, the `cadecon-activity.npz` reader and writer, and `toCsv`. `@calab/ui` has `Dialog`, `Menu` (with a description line per entry), `StepNav`, `Drawer` (moved from Admin), `DataTable`, `Toast`, `Confirm`, and in `@calab/ui/chart` figure export and an orange / purple map; `@calab/core` has the `x-changes-test` schema flag. (#681, #690, #707, #710, #712, #714, #716)
- Cala URL flags: `?review` and `?review=0` force the history review on or off for every run of the page (`?review=N` every N windows), whatever the setting, and run alongside the factor default. (#660, #667)
- CI and tests: `main` deploys to `dev.calab.miniscope.org` after green CI (version `dev`, hidden in Admin unless "Include dev builds" is on), with a weekly cleanup of files no longer in the build (`scripts/hosting/`). The Playwright smoke tests run in Chromium, Firefox and WebKit. Dependabot skips SolidJS majors and watches `crates/pyext`. A proptest bound of `xcorr_exact_on_texture` is recalibrated, with an explicit failure-persistence path. (#703, #704, #708, #711, #713, #715)
- Evaluations: `tools/cabana-eval` runs calibration and power on simulated sessions with planted tuning (results notes for place cells, auROC, PETH, the shift null on bursty cells and a calibrated p-value, which was measured and not adopted); in `tools/cala-eval/results/`, the precision of the motion estimate on a static recording (no estimator change; `2026-12-01-motion-precision.md`). (#689, #697, #698, #699, #701, #706)
- Dependency bumps (Dependabot). (#445, #555, #682, #686, #687, #705)

## [2.24.0] - 2026-11-30

The Cala beta. The two headline changes: the Final settle runs window by window from the compressed data by default, about 1.7× faster, and close pairs of cells come out slightly more correlated; and the run screen is redesigned, with a rail, **Run**, **Compute** and **Settings** tabs, and one scroll region. Settings move to a setup page that shows the data before anything runs. The cell size is set in µm for your microscope (detected from the recording, or picked from presets). Durations are seconds at the recording's own frame rate. Settings can be saved and loaded as config files and kept as project defaults, and a run can start from the cells of a past run. Runs at a target speed can be made repeatable. Live acquisition from a streaming source is in beta, as is the rest of Cala. There is a dark theme. Every folder you open is a project, written to `calab-project/` beside the data; **folders of the older `cala-results/` layout are not read**, so run their sessions again. The Python package `calab` is unchanged (`py/v0.6.0`), and the database needs no migration.

### Added

- Cala: **a setup page.** Opening a folder (one recording or an animal's sessions) or connecting to a live stream shows one page before anything runs. A **Data** card shows the first frame (raw, full range, with a scale bar and a ring the size of the footprint) and the sessions, frames, length, frame rate, field of view and microscope, each with where it comes from. Below are the sessions with their results (a single recording folder is named after the folder) and the settings, as cards: **Microscope and cell size**, **Stages**, **Speed**, and **Advanced** (folded). A value that is not the default is marked, with its source. A bar at the bottom says what will run and holds **Run** (or **Run plan**), with the reason and a **Show** link to the field, while a setting cannot run: a footprint outside 4–64 px, half-entered optics, text that is not a valid value, or a recording without a frame rate. Run opens the run page, which starts at once and shows the settings used, read-only. **Back to setup** and **Change settings and run again** return with the settings kept, and a saved result's **Run again with these settings** loads that run's settings. If the run cannot start, the page says why; an empty plan shows a hint instead. At phone width, a line above the sessions table says it scrolls sideways. `?live=<url>` still connects and runs at once. (#585, #588, #600, #618, #626, #647, #655, #656)
- Cala: **the cell size in µm, for your microscope.** Set the **Cell body diameter** (µm, default 10) and the **Footprint spread** (how much larger a footprint looks than the body, mostly from scattering; default 1.6). The footprint in pixels follows from the microscope's µm per pixel and is shown live under the fields. **Microscope** presets fill the optics: **Miniscope V4** (1.6 µm per pixel, 3.2 µm on 2 × 2 subsampled frames) and **Miniscope V3** (1.0 µm per pixel). A recording whose `metaData.json` names its microscope picks the preset itself, and the page says so. When nothing names it, a Miniscope V4 at binning 1 is assumed, and the page says that too ("Microscope not identified — assuming Miniscope V4. Change it if this is wrong."). With no microscope set, a frame that does not fit the assumed V4's sensor gets a warning. A frame is taken as binned only when its width is a whole fraction of the sensor's; any other width is a crop. A V4 recording gets the same 10 px footprint as before, but **a recording that names a V3 now gets 16 px**. The presets also set the microscope's **Point-spread σ** in µm (V4 2.4 µm, the 1.5 px used before at full frame; V3 2.5 µm), so a V3 traces footprints at 2.5 px instead of 1.5 px. **Footprint diameter in pixels** (Advanced) still overrides the cell size. The background ring and the flattener are Advanced settings in µm too. (#589, #599, #615, #646, #652)
- Cala: **a scale bar on the field of view.** It shows a round length in µm in every view and follows the zoom. When the Miniscope V4 is assumed, the label says so ("100 µm (assumed V4)"). It is an overlay only. (#597)
- Cala: **config files and project defaults.** **Save config…** and **Load config…** write and read `calab-config` JSON files. A file may set only some values and may hold comments; unknown keys are listed and ignored, and out-of-range values are refused. Each value on the setup page shows whether it came from a file, the project or your edit, and text you are typing in a field is not replaced by a value arriving from elsewhere. **Load config…** also takes a past run's `cala-export.npz` or `calab-run.json` and restores the settings it ran with, Speed block included. With **Also pin what the data set**, it also pins the values that run's recording set, such as a detected microscope (never the frame rate). The Export menu's **Config (.json)** saves a run's settings. **Save as project defaults** keeps settings in the project for every later run, or, with **This session only**, for one session. An example file is `apps/cala/docs/example-config.json`. (#576, #582, #614, #638)
- Cala: **start from the cells of a past run.** **Start from footprints of a past run** (setup page, Stages card) takes a result of the project or an export file, and which cells (**All**, **Pass QC**, **Listed ids**). **Refine + find new** starts Discover with those cells; it refines them and finds new ones, whose ids come after theirs. **Apply unchanged** traces the cells through the new recording as they are, with their ids, then runs Extract. The cells are aligned to the new session first. Cells that leave the frame are dropped and counted, and the run page shows the source, the cells kept and the shift. A run saved as a zip download is not listed: unzip it and pick its `cala-export.npz` as a file (the picker says so). Results note: `tools/cala-eval/results/2026-11-28-seeding.md`. (#594, #629, #656)
- Cala: **repeatable runs.** **Repeatable runs** under **Speed** (off by default) makes two runs of the same recording with the same settings at a target speed end with identical footprints and Extract results. The cost is a slower Final settle on long recordings (about +41 % on a 10-file 30 fps recording). It has no effect at **Max** or on a live stream. If a run loses the guarantee (it ran at Max for a while, a batch was dropped, look-back work timed out or failed), its run record says why and from which frame (`settings.repeatable_result`). At Max, the Speed block notes that results can differ slightly between runs. (#525, #567, #579, #583, #591, #609, #623)
- Cala: **Discover only.** Switching off **Extract after Discover** (Stages card) makes a recording's run stop after Discover. The run writes the footprints with the traces Discover solved as it read, and the export says so. It is on by default. (#586)
- Cala: **QC verdicts are provisional until Extract's QC lands.** The live peak SNR reads lower than Extract's, so a live "fail" is shown muted and outlined, not red, and is marked provisional, until Extract's QC replaces it. Export waits for that QC ("QC finishing…"), and the `.npz` says which QC it holds (`meta_json.qc_basis`). (#593, #610)
- Cala: **Max so far, a view of how far cell finding has got.** A new field-of-view view beside **Bg removed** (still the default): the brightest each pixel has been since the run started, so every cell that has fired stays lit. Over it, footprints are coloured by when they were found, so light without a footprint is activity no cell has claimed yet. A cell that is removed or merged keeps a dotted outline for 300 frames in every view, and the overlay legend counts them. Display only: the export's `fov_max` is unchanged. (#664)
- Cala: **AVI files over 1 GB open** (OpenDML, as written by ffmpeg and OpenCV); before, they were refused. A file whose writer never filled in its index is still refused, by name. (#653)
- Cala: **dark theme.** A system / light / dark switch at the top right of every Cala screen. Charts switch with it; the image and its display range do not. (#575)
- Cala: **Fun touches** (on by default; switch by the theme buttons). These are small moments tied to real events of a run: a bloom where each new cell is found, milestones, a glint when a stage finishes, and a session portrait at the end (Save PNG). There are also extra colour schemes (Rainbow by ID, Neon, Candy) and the **Live activity** colouring, where footprints light up by the light their cell adds, on the fixed display range of the **Bg removed** view. Two parts stay on with the switch off: Live activity as the colouring during Discover (until you pick another), and an **Onsets** strip under the image showing the share of cells firing over the last minute. None of this changes the data, a display range or a result, and reduced motion is respected. (#580, #587, #612, #619)

### Changed

- Cala: **durations are seconds at the recording's frame rate.** Times such as the look-back horizon, the motion template's time constant and the slow loop's event and statistics times were counted in frames tuned at 20 fps. They now convert at the recording's frame rate, so **recordings at other rates (30 fps is common) get the stated durations and their results change**; results at 20 fps are unchanged. Settings that are frame counts (the calibration, the background boxcar, the motion template's refresh and warm-up, the factor window) are named `_frames`. A recording without a frame rate in its files no longer runs at an assumed 20 fps: Run waits until you set the **Frame rate override** under the Data card's facts, where a wrong rate can be replaced too; the override reaches the run's export, its QC and the run file. `qc_eval` reads the rate from the recording (`--fps` overrides). Results note: `tools/cala-eval/results/2026-11-28-durations-follow-fps.md`. (#588, #659)
- Cala: **every folder opens as a project.** A single recording is a project with one session, so whatever you open writes the same files under `calab-project/` beside the data. These are `calab-project.json` (the sessions, the plan, defaults), one `runs/<run id>/calab-run.json` per run (settings, inputs, stages and the run record) and the `cala-export.npz` files. A live stream downloads its run as a zip when it ends. Without folder access, every run, a stopped one included, downloads its zip. Until the browser may write to the folder (and always in Firefox and Safari), the project is kept in the browser, and a run's file is kept until its zip downloads. A run file marks a session written only once its export is on disk, and a project folder that cannot be read (a permission error, a stale handle on a network drive) is an error: nothing is written over it. A run whose page closed (a closed tab, a reload, a crash) reads as **interrupted** at the next open. **Breaking:** folders of the older layout (`cala-results/`, `cala-project.json`, `cala-run.json`) are named in a warning and not read. Exports are format version 9 (v2.23.1 wrote 7); they carry the run file (`meta_json.run`) and the footprints' skirts, and older exports still open. (#578, #581, #582, #594, #624, #642, #655, #658)
- Cala: **a redesigned run page.** A **run rail** above the tabs holds every live figure and the run's buttons. A stage track shows Discover, Final settle and Extract in their own hues (blue, plum, orange; a finished stage is its full hue with ✓), and the line under it gives the running stage's time left and the whole run's. Below it, at most twice a second, are the **Cells** (with a sparkline), **Speed** and **Memory**, all on fixed ranges, then the machine: the CPU threads as squares filled with Cala's busy workers (the figure reads, for example, "5.6 of 18 busy"), and the GPU (the WebGPU adapter's vendor and architecture where the browser exposes them) with a chip for each job on it (motion correction, the window compressor). A browser cannot read whole-machine load, so only Cala's own workers' busy time is shown. Restart, pause, stop and Export ▾ sit in the rail, which keeps one height through the run; one line shows an error or warning, and the full card stays in the Run tab. The tabs are **Run**, **Cell**, **QC**, **History**, **Compute** and **Settings**, with Correlation, Flat field and Raw file under **More**. **Run** shows the progress (the running stage as meter rows, finished stages as one line each, Discover's panel opening with a **Visit rate** meter), then the plots, which share one time strip. **Compute** holds the Speed control, the worker squares (compression and the history review too), the compress and history-review lines and, folded, the time per frame. **Settings** holds the settings used, the seed line and the recording's facts. The Cell and QC tabs show QC metrics as bars with the pass threshold marked ("pass ≥ 5") and the median of all cells; the QC tab opens with a pass / fail / not measured bar that filters the table. The run screen scrolls in one place, the right-hand tab panel, with a shadow on the edge that has content beyond it; the setup page scrolls as a whole under its sticky bar. Narrow windows stack the rail above the image, with no sideways scrolling down to phone width. All apps share design tokens: faint grey text is darker, and buttons get a visible keyboard focus ring. (#550, #560, #561, #563, #566, #568, #571, #572, #584, #637, #666, #670, #671, #672, #673, #674, #675, #676)
- Cala: **the Final settle runs window by window from the compressed data.** A Final settle that reads the factors (the default) steps one factor window at a time instead of one rebuilt frame at a time, solving each window as Extract on factors does. It is about 1.7× faster in Chrome on the workshop recording (about a third of the visits, spread evenly over the tiles), and close pairs of cells come out slightly more correlated. The settle step shows **Refining visits per window** in place of visits per frame. A settle that reads the recording's file feeds frames as before, and the frame engine stays selectable in a config file (`settle.on_factors.engine`). Results notes: `tools/cala-eval/results/2026-11-30-settle-window.md`, `2026-11-30-settle-window-app.md`. (#636, #650, #669)
- Cala: **the live peak SNR is measured as Extract measures it.** Before Extract, each cell's peak SNR and pass are measured over the session so far, not over the last minute, so a clean cell that was quiet for a minute no longer reads "low SNR". It still reads lower than Extract's value. Results note: `tools/cala-eval/results/2026-11-28-live-snr-span.md`. (#592)
- Cala: **Background settle is dosed per live frame, not per second.** Below Max, the frames it re-reads depend on the frames seen, not the clock, so the same recording at the same target asks for the same frames on every run. Results differ slightly from earlier releases. (#565)
- Cala: **lengths follow the microscope.** The engine's tissue lengths (the motion search, **Largest shift** 24 µm, and its bounds, session registration, the history review, the slow loop's margins) are in µm or in cell diameters, converted with the recording's µm per pixel. On a Miniscope V4 (or an assumed one) at the default cell size nothing changes; on other microscopes or cell sizes results change. Results notes: `tools/cala-eval/results/2026-11-28-um-constants.md`, `2026-11-28-margins-follow-d.md`, `2026-11-28-review-follows-d.md`, `2026-11-30-motion-search-um.md`. (#590, #602, #603, #607, #627, #646)
- Cala: **faster, with the same quality.** The slow worker's per-frame intake costs about 30 % less, and its cluster stores take about half the time per frame; results change at rounding level. A library build filters each footprint alone, about twice as fast, so a cell's footprint no longer depends on which others were built with it (results within seed noise). The trace solve on frames with registration borders is faster, with bit-identical results. Tile visits load and decode their jobs faster with bit-identical results, and a Final settle visit that may only refine solves its fitting frames only when a refinement needs them (the same edits and footprints). With factors on (the default), Discover builds the field-of-view images in WASM, bit-identical and faster. Workers with nothing left to do are ended before Extract, which returns their memory. Results notes: `tools/cala-eval/results/2026-11-27-mean-field-fpstats.md`, `2026-11-28-mean-field-clusters.md`, `2026-11-29-flatten-tail.md`, `2026-11-29-settle-trace-fill.md`, `2026-11-30-visit-load-path.md`, `2026-11-30-visit-decode-columns.md`, `2026-11-30-visit-fit-on-demand.md`, `2026-11-30-compress-discover-cost.md`. (#554, #562, #577, #616, #635, #649, #651, #654, #665)
- Cala: **settings are range-checked by the engine too**, whether they come from the setup page, a config file or `qc_eval`, with the field named. (#613)

### Removed

- Cala: the multi-session setup screen and its **Multi-session run** and **Open animal project** buttons; every folder opens through the setup page. (#581, #585)
- Cala: the single-worker pipeline (`?pipeline=0`), which had no flat field, look-back, Final settle, Extract or factors. A `?pipeline=` in the URL is ignored. (#535)

### Fixed

- Cala: with the sensor flat field on (the default), motion correction overestimated shifts (about 4 % overall, 6–10 % late in a recording). Flat-field maps cached by earlier versions are not reused. Results note: `tools/cala-eval/results/2026-11-27-ff-motion-gain.md`. (#540)
- Cala: an export whose Extract read the factors (the default on a GPU) has its field-of-view images again. (#594)
- Cala: GPU motion correction that fails (out of memory, a lost device after a driver reset or sleep) goes on on the CPU from that batch, instead of giving all-zero frames or stopping the run. The run record says `wasm-failed` (`runtime.motion_backend`). (#645)
- Cala: cancelling Extract on factors, or a Restart, while a factor file is read no longer hangs the compressor and leaves later runs waiting forever. (#644)
- Cala: look-back that stops (no answer within 60 s, an error, a lost worker) shows its cause beside the look-back figures instead of only in the console. The run record lists dropped look-back requests in every run (`work.realised.lookback_drops`). (#639)
- Cala: **Export for CaDecon** on live traces (a live stream or a Discover-only run) counts the cells CaDecon can use ("k of N cells usable"): CaDecon skips cells with gaps, and the button said "N cells". (#643)
- Cala: a recording's opening warnings (a file cut short, dropped-frame entries, missing indexes, a `timeStamps.csv` that does not match the frames) were shown only at load. They now go into the run record (`input.warnings`, `input.timestamp_rows`) and so into every export. (#641)
- Cala: a config file that cannot be read shows a refusal, and a `?live=` run that fails to start says why on the start screen, instead of nothing happening. (#642)
- Cala: a failed cell-discovery worker stops the run with "Cell discovery failed: …" instead of leaving it waiting forever at the end of Discover. (#628)
- Cala: the Final settle no longer ends early with nothing settled when a look-back worker had just been started. (#631)
- Cala: a live stream that ends exactly where a warm-up read ends no longer stops with an error. (#625)
- Cala: dismissing an export's Save dialog no longer counts as an export, so leaving the run still asks before an unsaved result is dropped. (#626)
- Cala: after Extract is cancelled, the Run tab's Progress heading says so ("Discover done, Extract cancelled") and how to solve the final traces again. (#655)
- Cala: picking a folder with no readable files shows an error instead of doing nothing. (#601)
- Cala: the Workers display files the Final settle's work under **Final settle**. (#552)
- Cala: the Final settle's "Cells still moving" shows a dash when nothing was measured, a zero-width time window no longer breaks the Curve plot, and the CaDecon export honours a session's frame range. (#632)
- Cala: the run record's `url_flags.*.in_effect` says what the run actually did (including `?debug&visitrate=auto`). (#532, #538)
- Admin: the magic link signs you in instead of asking for the email again. (#531)

### For developers and evaluation

- Cala params: one definition of every setting, `CalaParams` (`crates/cala/src/params`), with label, help, unit, range and level. `npm run gen:params` writes the JSON Schema (`crates/cala/schema/cala-params.schema.json`), the TS types and golden files; drift tests fail on mismatch. The engine and every worker are built from the resolved params, and the run record has a `params` block (fingerprint, sources, values). Params version 6; `settle.on_factors.window_refines` sets the window settle's refining visits per tile per window, and `qc_eval --settle-engine frame|window` measures both engines; the run record gains `final_settle.engine`, the window counts and `params.psf_sigma`; older files are migrated as they are read. `qc_eval` takes `--params FILE`, `--dump-params` and `--scope <preset>`, and `tools/cala-eval/presets/qc-eval-legacy.json` reproduces its earlier no-flag configuration. `qc_eval --settle-visit-rate` runs a count-based Final settle as the app does. Bare `qc_eval --motion` is rigid, like the app (`--motion nonrigid` for the old behaviour). (#569, #573, #574, #595, #598, #599, #636, #646, #648, #650, #652)
- `@calab/project`: the app-neutral project files (`calab-project.json`, `calab-run.json`, `calab-index.json`), with schemas, generated types and the plan. (#578)
- `@calab/ui`: instrument primitives with fixed declared ranges (`Meter`/`MeterRow`, `StageTrack`, `Sparkline`, `SegmentedBar`, `RangeBar`, `Legend`, `Badge`, `Icon`), setup-page primitives (`ActionBar`, `SettingsSection`, `ProvenanceBadge`, `FactTile`), the schema-rendered `ParamForm`, and design tokens v2 with a dark token set. (#550, #551, #575, #576, #584, #600)
- Cala URL flags are read in `src/lib/page-flags.ts` only and listed in one table in `apps/cala/docs/run-record.md`. New: `?debug&detlog` (a per-run determinism log; `scripts/detlog-diff.mjs` compares two) and the opt-in Auto Discover visit rate `?debug&visitrate=auto` (the fixed 0.15 stays the default; `tools/cala-eval/results/2026-11-26-visit-rate-auto.md`). `?debug&repeatable=0|1` overrides the setting. (#528, #564, #591, #617)
- Analytics: a `project_opened` event, and a single recording reports `mode` `separate` instead of `single` (`docs/analytics.md`). (#581)
- Removed concluded experiments and dead code: the cluster-replay switches `discover.cluster.admit|carry|iters`, `sign=own` and their `qc_eval` `--joint-*` flags, the CoreTest/Rings/Basin support rules, look-back frames in the reservoir, the settle-visits mode, the prefilter and static flat-field eval paths, the `threads` feature, the `keepSlow` option, and unused WASM bindings and app code. (#533, #536, #537, #541, #542, #543, #559, #611)
- Refactors and tests, with no change to results: the split of `discover/mod.rs`, `slow-runner` and `pipeline-store`; one place builds a run's cell options; named multiples of the cell diameter; the plain and mean-field statistics forms in the type; window moments on factors (not yet called; `tools/cala-eval/results/2026-11-29-factor-moments.md`); shared eval helpers, test RNG, `.npy` reader and fixtures; an honest xcorr shift proptest. (#526, #539, #544, #545, #546, #547, #548, #549, #605, #621, #633)
- Comments across the repo follow the comment policy, `CLAUDE.md` holds the conventions for coding agents, and `docs/ARCHITECTURE.md` points at calab.miniscope.org. Background settle identifiers are `bgSettle*` in code (the `csettle` URL flag and record keys keep their spelling), and `errMsg` lives in `@calab/core`. (#534, #553, #556, #557, #558, #637)
- Evaluations (results notes in `tools/cala-eval/results/`): Discover visits on cell-free tiles (`2026-11-28-discover-visits-on-empty-tiles.md`), a 16 µm cell size on a Miniscope V3 (`2026-11-28-cell-size-v3.md`), parked merge experiments (`2026-11-28-merge-evidence.md`, `2026-11-28-split-soma-merge.md`), factors as the recording default and `qc_eval --extract-factors` (`2026-11-29-factors-default.md`), background lengths on a V3 halo sim (`2026-11-29-background-lengths.md`), a persistent per-tile SVD basis (no-go; `2026-11-30-svd-m0-persistent-basis.md`) and the Final settle in window-sized steps (`2026-11-30-settle-step.md`). (#570, #604, #608, #620, #622, #630, #634)

## [py/v0.6.0] - 2026-11-27

Python package `calab` `py/v0.6.0` only; the web apps are unchanged (`v2.23.1`). It also ships the `calab` changes made since `py/v0.5.0` and listed under earlier releases (for example the `.calaraw` reader and the CaDecon warning on rectified input traces).

### Changed

- Python (`calab`): the bridge now opens the apps at <https://calab.miniscope.org> by default (app manifest `https://calab.miniscope.org/apps.json`; the old `miniscope.github.io` host still works and still reaches the bridge). `tune()`, `decon()` and `launch()` take `version="2.23.1"` to open a kept release at `/<App>/v2.23.1/`. `PAGES_BASE_URL` stays as an alias of the new `SITE_BASE_URL`. `CALAB_APPS_MANIFEST` and `app_url=` work as before.

## [2.23.1] - 2026-11-25

### Added

- Releases also deploy to the lab's own server, <https://calab.miniscope.org>, where every release stays reachable at `/<App>/v<version>/` (e.g. `/CaTune/v2.23.1/`) and `/<App>/` is the newest. GitHub Pages keeps deploying as before. The server build (`npm run build:site`) uses relative asset paths; sign-in links return to the page they came from on either host, and the `geo-session` and `donation` edge functions accept the new origin. See `docs/CONTRIBUTING.md`, "Releases and hosting".

### Fixed

- Cala: **a recording held below 16 fps by the visit rate can speed up again.** The visit-rate governor judged its speed in 1 s windows and skipped any window with fewer than 16 frames, so once it held a run below 16 fps (early in a recording, when visits are slow) it could never raise the hold again; a 3 h recording stayed at about 5 fps for minutes. A short window now stays open until it has 16 frames (#522).

### Changed

- Cala: **faster Final settle at Max.** The Final settle now earns its refinement visits per settle frame (0.4 visits per frame, `?debug&settlevisits=R|off` to measure), not from whatever time the slow worker had spare, so its visits no longer depend on machine speed (#520). On machines with 12 or more cores at Max, the settle on factors also runs a second look-back worker (the settle pool), stopped once the final library is built; the workshop recording's settle went from about 198 s to about 150 s with quality on the sims within run-to-run noise. Because the two look-back workers can answer in a different order, results at Max can differ slightly between runs; set a target fps for repeatable runs (#521). Timing instrumentation for the factor settle (#518).

## [2.23.0] - 2026-11-25

### Added

- Cala (`?factors=gpu`, the recording default): a recording's frames are compressed on the GPU (WebGPU) while Discover runs, in windows of the GPU compressor's length, and the Final settle and Extract read those factors. While the GPU's ring is full, Discover waits for it (the export's `compress_wait_s` and `compress_waits` say how long and how often); a GPU without progress for 30 s while Discover waits, a lost device or a browser without WebGPU gives the factors up and the run reads the file, saying why. The GPU holds the frames in a ring of two windows (1,200 frames: 864 MB at 600 px, 96 MB at 200 px), or a window and a quarter (750 frames) where that does not fit, plus about 0.13 GB of work buffers (32 MB each, so one batch's GPU submission stays short on weak integrated GPUs). It asks for no raised WebGPU limits: ring blocks hold as many frames as one buffer may (fewer for frames over ~668 x 668 px), and the work buffers halve until they fit; a frame larger than one buffer gives no factors and says which limit. The export records `compress_window`, `compress_ring`, `compress_backend`, `compress_wait_s` and `compress_waits`.
- Cala (experimental, `?factors`): a live stream settles and extracts on its own factors after it ends. Discover runs as before; the stream's export keeps the live traces (`traces_live`) beside Extract's and is format version 7. Exports without these fields stay at version 6.
- Cala (experimental, `?factors=file`): a recording's Final settle and Extract read the factors Discover wrote when they are complete, and re-read the file otherwise (never waiting beyond the last window). The Run panel and the export (format version 7, `settle_source`, `source` and their reasons) say which source each stage read.
- Cala: Extract on factors solves each window from the factors without rebuilding frames (the factor extractor of #437), on up to 6 helper workers at once (6 on 10 cores); a window where a pixel without data lies under a cell is solved on rebuilt frames as before. The traces match the rebuilt-frame route to about 1e-4, apart from each window's first frames (every window starts the solver cold). The export of a factor run records `extract_engine`, `factor_windows_projected`, `factor_windows_rebuilt` and `extract_workers`. On a 3-min 600 px stream Extract took 1.5 s on six workers against 24 s before.
- Cala: the compressor shares each window's tiles with helper workers (the compress pool): one worker while Discover reads on most machines, up to 4 after its last frame (3 on 10 cores), so a `?factors=file` recording's Extract can read its factors and a stream's wait for its last window is shorter. The factor files are the same bytes for any number of workers. Window files waiting for compression are capped (8 GB, or half of the storage the browser allows); past the cap the run's factors are given up and the file is read. The export of a factor run records the pool (`compress_workers`, `compress_workers_after`, `compress_behind_frames`, `compress_backlog_peak_bytes`, `compress_fps_after`).

### Changed

- Cala: **a recording compresses on the GPU and settles and extracts on its factors by default** (what `?factors=gpu` did); `?factors=0` turns factors off for recordings as for streams (no compressor; the settle and Extract read the file), and `?factors=file` keeps the CPU route (experimental). Without WebGPU, or when the GPU route cannot start, the run reads the file and the Run panel and the export say why. A GPU that makes Discover wait more than 10 % of its time (after each window from the third on, while the recording runs) gives its factors up and the run reads the file, saying how much it waited. A Joint run of several sessions has no factor route, as before. A recording's export is now format version 7 (`settle_source`, `source` and the compress fields); `?factors=0` exports as before. `?compress` alone on a recording is a GPU factor run too; `?factors=0&compress` gives plain tiles.
- Cala: the compressor starts each tile's sketch near the rank that tile kept in the previous window (at least 16, instead of 40 every window), so it rarely redoes a tile's SVD at a larger size. About 30 % less compute per frame at 600 px and 23 % at 200 px in WASM; what it keeps differs from before by less than two runs of the old compressor differ from each other. The factor files stay the same bytes for any compress pool width.
- Cala (experimental, `?factors=file`): when a recording's Final settle re-reads the file because the compressor is behind, the compressor stops and drops the run's window and factor files, so it no longer slows the settle and Extract (which reads the file too, and says why).
- Cala: **a live stream settles and extracts on its factors by default** (what `?factors` did); `?factors=0` runs a stream on Discover only, as before. What changes for a stream: every stream export is format version 7, with the live traces as `traces_live` beside Extract's `traces` and `traces_signed` (a stream whose factors were not usable exports as before, format 6); the factors take about 55 MB per 1,000 frames at 600 x 600 in the browser's storage (OPFS), with no free-space check, and a failed write ends the stream at Discover's library; `?compress` on a stream is a factor run (offset grids, no back-fill); `?compress&review` turns the default off and keeps the review (it reads plain tiles only). The compress worker exists on every page but `?factors=0`. Recordings compress on the GPU and use their factors by default (see above); `?factors=file` stays experimental.
- Cala (experimental, `?compress`): the compressor writes factor format v2 (plain tiles, two SVD power iterations, per-pixel discarded variance and valid share; v1 files still read), and the crate can cut and blend the frame on two offset grids. `qc_eval --factors-out` and the history whole-test read and write v2.
- **Share recording (cala):** the "CaLab team may contact me" checkbox is gone; signing in with an email already covers it. The lab server now keeps each sharer's sign-in email in a private `contact.json` next to the recording (from the edge function's `ingest_list`), so the lab can reach them later; it never goes into `donation.json`, NWB files or DANDI.
- **Cala: fixed Discover visit rate.** How many cells Discover finds depends on how often it revisits each tile, and that used to be whatever time was spare: about 0.2 visits per frame at Max and about 4.7 paced at 30 fps, so the same recording gave different cells on a fast or slow machine, or at another Speed. Discover now keeps it between a floor of 0.1 and a cap of 0.2 visits per frame, aiming at 0.15 (in `VISIT_RATE`; chosen from constant-rate runs on full-length sims and real data: recall levels off near 0.2, more visits add mostly false cells, and fewer visits leave the slow worker more time, so Discover runs faster; only the first ~2000 frames find cells a little later). The cap lives in the slow loop (a visit credit per observed frame, recordings and live streams); when the workers cannot reach the target, a recording's frame loop is held slower than the Speed setting and the Speed block says so ("Held at N fps to keep refinement at 0.15 visits/frame"). A live stream keeps the cap only (it cannot slow down). The Speed block's "max now" is the speed the run can reach while keeping that rate, not the frame loop's own top speed (which could read about 2x higher); the record keeps both (`max_fps_median`, `fast_max_fps_median`). The run record has the bounds and what the run achieved (`work.visit_rate`). `?debug&visitrate=off` restores the behaviour before; qc_eval has `--visit-rate R`. See `apps/cala/docs/stages.md`.
- **Cala: cheaper Discover visits, same results.** A visit's tests rebuild and re-solve nearly the same patch problem many times (the tile's model, plus or minus a cell, on a few backgrounds). The slow loop now skips cell pairs whose footprints are apart in 2-D, reuses the Gram terms, column dots and solves it already has within a visit, and finds moat levels by table lookup. Every visit's result is bitwise the same as before (236 visit jobs replayed from a 23,711-frame recording), and costs about 45% less once tiles hold 100+ cells (40–50% per visit late in the recording). qc_eval has `--capture-jobs DIR` and `--replay-jobs DIR` to time and compare visits between builds.
- **Cala: warm-started visit solves.** Each comparison in a Discover visit (a cell added or not, a pair merged or kept, a refined or split footprint) solves the patch model with and without the change on the same frames. Those solves now start from the unchanged model's solution, and so does a re-solve of the unchanged model itself, so every arm of a comparison starts from the same point and stops by the same rule. That cuts the solver's sweeps by about 45% and visits by about 6% (10–11% once tiles hold 150+ cells). The results are no longer bitwise those of a solve from zero, but the comparisons move by less than 0.002 of their noise scale and none of the 236 replayed visit jobs changed a decision. `SlowLoopConfig::warm_start` (on by default; qc_eval `--warm-start on|off`).
- Cala: cheaper visit jobs (encoded in one exactly sized pass, #514) and an exact library build (#516), both with bitwise the same results; the Final settle on the recording (`?factors=0`, or when the factors are not ready) waits for its final inputs and prepares the next look-back request ahead (#515).

## [2.22.2] - 2026-11-24

### Changed

- **Share recording (cala):** the data donation feature is now called "Share recording" / "shared recordings" in the UI, and deletion requests no longer show a personal email.

### Fixed

- **`donation_to_nwb.py`:** runs `dandi` from its own virtual environment, so the upload works without activating it.

## [2.22.1] - 2026-11-23

### Changed

- **Donate data (cala):** the form's descriptive fields (indicator, species, brain region, expression, preparation, behavior, strain / genotype, scope) are now click-to-open dropdowns with presets and an "Other…" entry for a custom value; before, presets only appeared while typing, and not at all in some browsers. New preset lists for expression, preparation, behavior, strain / genotype and specific scope models in `packages/community/src/field-options.ts`, for reuse by the other CaLab tools.

## [2.22.0] - 2026-11-23

### Added

- **Donate data (cala):** send a recording to the CaLab team from the Run tab, either public on DANDI (CC BY 4.0, citable, listed under 'Browse donated recordings') or CaLab only.

## [2.21.1] - 2026-11-23

### Changed

- Cala: **clearer Run tab, worker grid and pre-run settings for sessions.** The multi-session setup screen and a project's run plan now have **Discover settings** (Look-back, Final settle level), so they can be chosen before the sessions start; before, they were only in the Run tab, which appears after the first session has already started, with the Final settle level locked while Discover ran. The Final settle level can now be changed during a run: it applies from the next Discover start, which in a Separate run is the next session (the Run tab says "this run: X, next session: Y"). The Run tab is ordered as it is used: **Settings**, **Progress** (status, convergence, look-back and Extract lines, Speed, Workers), **Results** (Extract, Export); "Find new cells" sits under **More settings**, and "Extract after Discover" is shown as always on in a session run (which always Extracts). The work display's per-worker bars are now a compact grid of squares, one per worker, filled bottom up with one colour per job (each as tall as that job's share of the last second) and showing the busy percent inside, with a caption, a fixed legend and hover detail; its height is fixed, so it no longer grows when the first reading arrives. The single progress bar above the tabs is now a **stepper** of the three main steps, Discover → Final settle → Extract: each box fills with its own progress and shows its percent and frames/s, the running one has a coloured edge and moving stripes, finished ones a ✓, and steps that will not run are dimmed. The Run tab's Progress section has one panel per step with the same header (name, state, %, frames/s, time left) and bar: Discover keeps its convergence plot, the Final settle and Extract panels have a frames/s trace over the step and their facts (cells still moving, footprints settled; traces solved). The work display's separate Stages block is folded into these panels. Renamed labels (display only; history keys, run-record and export fields unchanged): work kinds Live → **Read frames**, Discover/Discovery → **Find cells**, Spare → **Idle**; Work now → **Workers**; convergence chip Settling → **Cells still changing**; Discover cells → **Find new cells**; footprint updates N → **footprint helper N**; project Chain selected → **Run selected jointly** (plan groups read "Joint: N sessions").

## [2.21.0] - 2026-11-23

### Added

- Cala: **look-back and the Final settle in Joint runs** (several sessions read as one recording, the default multi-session mode). With the Refine stage gone, a Joint run had no footprint refinement after Discover; now it has the same look-back, Background settle and Final settle as one recording. While Discover runs, look-back re-reads frames of the session it is reading only (from a session's first frame on, an earlier frame is never re-read; new WASM `SlowLoop.setLookbackFloor`). The Final settle samples the whole run as before (same plan and cap) and preprocesses every frame as its own session's, as Extract's replay does: the session's recorded re-registration before the rigid shift, and the back half from that session's own state (stage C now also snapshots each session's first and last batch). The run record's `lookback_ran` is true for Joint runs. See `apps/cala/docs/stages.md`.

- Cala: **Auto speed** in the Speed block (recordings only). Pick how much extra time over a Max run you will spend (+50 %, +100 %, +200 %; default +100 %). Auto estimates the Max run's time from the measured Max rate and the frame count and sets the target speed so Discover ends near that budget (the Final settle comes on top), looking again every 2,000 frames or 30 s, never below the smart floor and never above Max (a new target within 15 % of the current one is ignored). It runs at Max until the Max rate is measured. The run record fills `auto_decisions` and `auto_extra_time_share`; replaying a record plays the realised targets back as a curve. Quality-driven control is not part of this. See `apps/cala/docs/run-record.md`.

- Cala: a versioned **run record** saved with every result: how the run was made, so it can be reproduced. It is `meta_json.run_record` in each `cala-export.npz` and `cala-run-record.json` beside `cala-run.json` in automatic runs. It holds the app version and git commit, the WASM engine version, every user-facing setting (defaults included), the URL and `?debug` flags in effect (`?live=` hosts are never written), the input (file names, sizes, frames, fps, sessions, mode), each stage's start and end, the final settle (frames fed, stopped early or not), time-stamped target-speed changes, the settle cap, pool size and governor summary, achieved fps, and machine context (cores, memory, GPU adapter description; no IP, no user identity). Empty named slots are reserved for the slider, curve and auto-mode work. With `?debug`, `__cala.applyRunRecord(json)` re-applies a record's settings. No analytics fields were added. See `apps/cala/docs/run-record.md`.

- Admin: a read-only **Schema status** panel on the Overview tab reporting which database migrations are applied (production migrations are applied by hand, and 008 and 015 were once skipped unnoticed). It uses the new optional `supabase/migrations/019_schema_fingerprint.sql` (`schema_fingerprint()`, admin-only, read-only, booleans only); **the project owner must apply 019 by hand** to enable it, and until then the panel shows "unknown" without affecting the dashboard. `supabase/README.md` lists the expected fingerprint per migration.

- Cala (experimental, off by default): a joint footprint update for overlapping cells in the Refine stage (`SlowLoopConfig::joint_update`, `qc_eval --joint-update refine`). Cells whose footprints overlap (normalised whitened overlap ≥ 0.05, at most 6 per cluster) keep a compact history of their residual (K numbers per fitting frame over one statistics half-life). A refine visit re-solves the stored frames' traces with the current footprints, refits the footprints jointly (non-negative) and accepts the members' new footprints together or not at all. On the 14-sim demixing suite it lowers the close-pair trace correlation excess +0.150 → +0.106 and the share of bitten neighbours at 0.75-1 soma diameters 0.49 → 0.34 (14/14 and 13/14 sims), with matched and false cells unchanged; the Refine pass's slow-loop frame cost rises about 30 %. The cluster support rule and Discover use are not done yet. See `tools/cala-eval/results/2026-11-17-cluster-replay.md`.

- Cala (experimental joint update): a cluster's history now follows its cells when their statistics disks move (re-expressed onto the new pixels, new pixels starting at the current model) instead of starting over, and stores cover only the cells' statistics disks. On the 14-sim suite against the first version: bitten neighbours at 0.75-1 soma diameters 0.34 → 0.20, close-pair trace correlation excess +0.106 → +0.084, footprint correlation with ground truth 0.9899 → 0.9920 (close pairs 0.9879 → 0.9917, 14/14 sims), isolated cells and matched/false cells unchanged; one Refine pass now beats three Refine passes without it. Open: footprints over-filled at a neighbour's centre 6.7 % → 7.5 % (main 5.9 %), and the Refine pass's slow-loop cost is +9 % (static) / +14 % (motion) over the flag-off pass. Off by default; `qc_eval --joint-admit`, `--joint-carry` are measured, unadopted switches. See `tools/cala-eval/results/2026-11-18-replay-stage2.md`.

### Changed

- Cala: pre-beta polish. The status chip and the stage strip follow the stage (Discover, Final settle, Extract, Done), the run options and Extract/Export sit under the Speed block, worker rows and the speed floor use plain names, the Speed track greys out once Discover is done, Start in a multi-session run says why it is disabled, and "Open another folder" asks before dropping an unexported result.

- Cala: the Bg removed view's fitted white level now has 3.5x headroom over the 0.5-99.5 % fit (about 6 → 20 on real 1p recordings), so active cells no longer saturate at the default range. Other views are unchanged; the range is still fitted once and held.

- Cala: **look-back and the Final settle are now the default for recordings, and the Refine stage is removed.** Discover of a recording re-reads earlier frames for each new cell and ends with a Thorough Final settle, so footprints converge without replaying the recording. The evaluation (`tools/cala-eval/results/2026-11-22-beta-gate.md` and the settle-size study) found fewer bites, less crosstalk and fewer false cells than Discover + Refine, with the same true cells. The Refine button, readout and plots, the "Refine runs before Extract" setting of multi-session plans and the project table's Refine column are gone; the worker's `refine` replay path and the lossless forward pool went with them. Look-back stays an option (**Look-back refinement** checkbox, or `?lookback=0` for off); it is off for a live stream, for a Joint run of several sessions (the run panel says why) and with `?pipeline=0`, where footprints get no refinement after Discover. Streaming is unchanged. Old data still loads: results and run records that list `refine` stage runs open (shown as "Refine (removed stage)"), and applying a run record that used Refine warns that it has no Refine replay. The run record no longer writes `refine_runs`, the project manifest's `settings` no longer holds it, and analytics no longer send it (the server still accepts it from older versions). The Rust engine keeps its Refine edit scope, which the Final settle uses. "Extract after Discover" is now on by default for recordings, so Extract follows Discover and its Final settle directly (turn it off to inspect the footprints first).

- Docs and Admin: a note that runs from local or dev builds send no analytics (no Supabase environment) and are not counted in Admin.

### Fixed

- Cala (pre-beta browser check): the Speed block said "Discover will read at this speed once it starts" (or the Auto/Curve pre-run sentence) through the whole Final settle and Extract; it now says Discover has read every frame and a change applies to the next run. After Auto or a curve went to Max, the headline kept the governor's last paced reading (e.g. "99.3 fps achieved · target Max" for 15 s while Discover ran at about 130); at Max it now shows the live top speed. A paced run's status line was empty until the governor's first reading; it now says "Measuring the speed." The floor mark and "max now" no longer move after Discover's last frame (the Final settle's load is not a live rate).
- Cala: a run record's replayed curve (`__cala.applyRunRecord` of a Curve or Auto run) was replaced by the saved Curve preset when the recording opened (the Speed block's brief pin to Max while look-back becomes available restored the preset, not the curve). It now restores the exact curve.
- Cala: a Joint run's status read "Running session 1 of 2" for the whole run; it now reads "Running all 2 sessions (Joint)".

## [2.20.0] - 2026-11-17

Web apps `v2.20.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala no longer leaves "bites" in footprints where a close neighbour sits, which
also cuts the crosstalk between close cells' traces. A new Correlation tab plots
pairwise trace correlation against distance. Plans and run status show the Refine
setting, and analytics count sessions per run (Admin splits them by Joint, Separate
and single-session runs). Plus internal cleanup. No database migration needed.

### Added

- Cala: a **Correlation** tab (live run and saved result) with the pairwise trace correlation against centre distance diagnostic for incomplete demixing: median and IQR of Pearson r per distance bin (<0.5 to 3-6 soma diameters, traces high-passed with a 15 s moving average), a dotted far-pair (1.5-3 D) reference line and a fixed -0.1 to 0.5 y axis, drawn over a small semi-transparent scatter of the individual pairs (continuous distance axis 0-6 D, off-scale points counted). Computed once on demand in a worker from all pairs within 6 D (thinned uniformly only above 400,000), 0.2-1 s for 650 cells x 18,000 frames.

### Changed

- Cala: neighbouring footprints are no longer left "bitten". A cell found after its neighbour was born without the light under that neighbour's centre and kept the hole, which leaked its events into the neighbour's trace. The refine gate now accepts a refinement from the running statistics when it lowers the held-out error at all (`SlowLoopConfig::refine_z` 3 → 0; the split-half test still applies, reservoir refinements keep `absorb_z`). On the dense static sims the footprint value at a neighbour 0.75-1 soma diameter away goes from 0.00 to 0.51 of truth (pairs sims: 0.11 → 0.61), trace leak there falls by a fifth to two fifths and close-pair trace correlation excess by about a fifth, with matched cells 991 → 1016 and no more false cells; Refine passes accept about 5× more (small) refinements. Discover is affected as well as Refine. `qc_eval --refine-z` sets it for comparison. See `tools/cala-eval/results/2026-11-17-refine-gate-refill.md`.
- Analytics (Cala): run events now describe what the run processed. `sessions` is the sessions in that stage run (Joint: all of the plan's, Separate and single: 1), and new `plan_sessions` and `refine_runs` fields carry the plan's size and its Refine setting (plans only; aggregate numbers, no migration). Admin: the Cala "Runs by stage and mode" table adds the sessions processed per stage, split Joint, Separate and single, and still reads older events (a Separate or single run counts as one session).
- Cala: the plan summary (project view and session list) and the run status show the Refine setting ("Refine runs: N before Extract"), with a warning when it is 0 (Extract runs straight after Discover and footprints are not refined). A regression test pins that Joint and Separate plans run Refine once per Refine run before Extract.
- Cala: removed unused internal discovery and motion fields, an uncalled discovery helper, and unused overlay/GPU binding code and worker types. Refine and Extract share their replay startup configuration; the native evaluation tools share their ground-truth reader. Consolidated local WASM initialization across 11 test suites while retaining all test cases.

## [2.19.1] - 2026-11-16

Web apps `v2.19.1`; the Python package `calab` is unchanged (`py/v0.5.0`).
Admin hotfix (the dashboard stuck on "Loading analytics..."), Cala visitor
geography, and shorter usage-statistics notices. After deploying, paste
`supabase/functions/geo-session/index.ts` into the `geo-session` function in the
Supabase dashboard so the geography lookup takes effect.

### Fixed

- Admin: the dashboard stayed on "Loading analytics..." on the live site. Sessions were read by naming columns, and production lacks `analytics_sessions.is_anonymous` (migration 008), so the read failed; the error then escaped the loading state without a banner. Sessions and events are read with `select('*')` again, missing columns are reported in a banner and degrade (signed-in accounts shows n/a), and an `ErrorBoundary` with Retry guards the dashboard. Reads now use keyset pagination (offset paging was O(n) per page on `analytics_events`), load sessions and submissions first and events in the background with per-table progress, Stop and "Load 7 days instead" controls, a 30 s timeout with one retry per page, and per-table timing in the console. Optional migration `018_analytics_admin_read_performance.sql` adds matching indexes and a cheaper admin RLS expression.
- Analytics: sessions recorded no country or region since the `geo-session` function started reading `cf-ipcountry`, which Supabase's gateway does not forward. The function now looks the visitor's IP up once over HTTPS (ipwho.is, geojs.io as a backup, 1.5 s timeout each, no geography on failure) and never stores or logs the IP. The privacy notices (landing page and Cala) now say so.

## [2.19.0] - 2026-11-15

Web apps `v2.19.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala gets usage analytics (with a privacy notice, an opt-out and an optional
beta-tester tag), four speed and memory improvements, and the Admin dashboard
is rebuilt. Run `supabase/migrations/017_analytics_event_name_shape.sql` on the
Supabase project to store the new Cala events (the apps work without it).

### Added

- Admin: analytics dashboard overhaul. Global filters (app, UTC date range with previous-period comparison, version, dev builds hidden by default, kept in the URL hash); Overview with unique browsers, returning rate, signed-in accounts and median session; new Cala tab (funnel, runs, failures, unfinished-run rate, WebGPU and hardware mix, fps and failure rate by hardware, version-over-version comparison with regression flags, boundaries); new Users tab (new vs returning, retention cohorts, most active browsers with a per-browser drawer, testers); Geography, Usage (funnels, first-touch referrers), Submissions (search, sort, pagination) and Export (CSV and JSON of the filtered data with column docs) rebuilt. A dev-only synthetic fixture mode (`?fixture=1`) is excluded from production builds. See "Admin app" in `docs/analytics.md`.
- Cala: run telemetry now reports `peak_wasm_mb` summed over the main thread and all workers (it was almost always absent: the solver WASM lives in workers) on `run_finished` and `run_failed`. Workers report their heap over a low-rate `BroadcastChannel`.
- Cala: a once-per-session coarse hardware snapshot: new `device_info` event (OS family, CPU cores, memory class, browser major version, display scale) and GPU architecture/device/description and buffer limits on `webgpu_info`. The privacy notice says so; the existing opt-out covers it.
- Cala: usage analytics events (`run_started`, `run_finished`, `run_failed`, `boundary_summary`, `results_exported`, `webgpu_info`, `file_imported`) with aggregate numbers and categories only; failures report only a category and error class, never message text. See `docs/analytics.md`.
- Usage statistics opt-out (Cala start screen, landing page footer; Do Not Track is honoured) and an optional, off-by-default beta tester tag (32 characters, `[A-Za-z0-9 ._@-]`). The landing page notice now says what is collected.
- Migration `017_analytics_event_name_shape.sql` validates `analytics_events.event_name` by shape instead of a fixed list; it must be run on the Supabase project (the client works in either order).

### Changed

- Cala: Extract combines its ring trace solver’s Gram and background coupling rows once per frozen library, reducing repeated sparse work. Discover and Refine retain their original arithmetic.
- Cala: sensor flat-field shift bins store only field-of-view pixels, retaining float64 accumulation. Refinement computes its fixed weight maps once per solve instead of every iteration.
- Cala: the pipelined back-half preprocessing and trace/QC solve share one WASM batch, removing a redundant full-frame copy without retaining JavaScript views into WASM memory. Timing labels distinguish the combined back+trace stage.

### Fixed

- Analytics: events fired while the session is still being created (cala's `webgpu_info` at startup) were silently dropped. They are now queued (at most 25) and sent once the session exists.
- Admin: every analytics read is paged (it stopped silently at Supabase's 1000-row default), the last second of an end date is no longer dropped, weekly buckets use UTC weeks (they shifted by a day in non-UTC time zones), session duration is a median with a 4 h cap instead of a mean skewed by tabs left open, "Unique Users" counted only signed-in accounts, and a failed delete is reported instead of ignored.
- Cala: adding newly found cells no longer copies every existing trace buffer
  just to reduce the per-cell history share. Trace histories use 1024-frame
  blocks; a resize releases whole old blocks and copies only partial boundary
  blocks, while keeping the same frame alignment, retention window and byte
  budget.

## [2.18.1] - 2026-11-14

Web apps `v2.18.1`; the Python package `calab` is unchanged (`py/v0.5.0`).
Fixes a v2.18.0 regression: in Chrome at GPU speed, Refine's tab memory grew by
gigabytes within seconds until Refine stalled.

### Fixed

- Cala: Refine no longer stalls with the tab's memory growing to 6-12 GB in
  Chrome on a machine with a real GPU. v2.18.0 "freed" consumed buffers in its
  workers with `ArrayBuffer.transfer(0)` (tile visit jobs and results, raw
  frames for the flat-field estimator). In Chrome that keeps the memory with
  an empty buffer that V8 counts as zero bytes, so no garbage collection is
  triggered for it. At the ~300 tile visits a second a GPU-speed Refine makes
  (3.35 MB each) the tab grew by about 1 GB/s. The buffers are now simply
  dropped and collected as usual; Refine stays at Discover's level (about
  2 GB for a 10-minute session).

## [2.18.0] - 2026-11-13

Web apps `v2.18.0`; the Python package `calab` is unchanged (`py/v0.5.0`; the
rectified-input warning in its `_compute` ships with the next `py/` release).
Cala becomes multi-session: open an animal's folder, see every session with its
metadata and cala status, and run Joint chains (one cell library carried
across sessions, with re-registration and brightness/noise correction at each
boundary, and a per-boundary health flag) or Separate runs, with results
exported per session to a parallel `cala-results/` tree and viewable read-only
later. Refine no longer pauses or slows over long runs, the tab uses about
0.4-0.5 GB less memory, an intermittent "non-finite pixels" crash is fixed, and
the right-hand column is reorganised into tabs under an always-visible run
strip.

### Added

- Cala: session-boundary health flags in Joint runs. Discover judges each
  boundary ok, warning or failed, with a plain-language reason: the
  re-registration's match against the same correlation within the sessions
  before (and against a chance level, the moving image mirrored) and a fit
  pinned at the edge of its search; whether the floor and noise corrections
  held over the next 30 s; and whether the library carried over (new cells,
  cells going silent at once), each against its own within-recording null
  (`src/lib/boundary-flags.ts`, `BOUNDARY_FLAG_RULES`). Shown as a badge on
  the session's row in the project table (with **Re-plan as Separate** for a
  failed one), in the run's session list, in History ("boundary check"), on
  the cell trace's boundary line and in View results; stored in the export
  (`meta_json.session.boundary`, export format 6), `cala-session.json`, the
  run manifest and the project index. Observers only: processing is
  unchanged. `qc_eval` writes the null samples to `boundary_null.tsv` and the
  chance level and pinned edges to `session_boundaries.tsv`;
  `tools/cala-eval/boundary_flags_eval.ts` runs the app's monitor on a
  qc_eval run; `stitch_sessions.py --b-source` stitches two different fields
  of view. Calibration:
  `tools/cala-eval/results/2026-11-13-boundary-flags.md`.

- Cala: session boundaries in Joint runs. Where a new session starts, cala
  re-registers it to the previous session (a similarity transform: ±3°
  rotation and a ±40 px translation search against the mean of the previous
  session's last 100 registered frames, applied to the whole session before
  the per-frame corrector), re-seats the flicker reference, maps the
  background floor into the new session's brightness (a gain and offset
  fitted on the session's first batch) and rescales the noise map. On
  stitched two-session sims this removes most of the baseline bump after a
  brightness step and recovers the cells of a rotated session (results in
  `tools/cala-eval/results/2026-11-13-session-boundary-fix.md`). Batches are
  cut at session boundaries; within a session nothing changes and one-session
  runs are byte-identical. Refine and Extract replay the recorded transform.
  `PipelineOptions.sessionFix` (default on) switches it off. `qc_eval`
  gains `--sessions` / `--session-fix` (and `session_boundaries.tsv`).

- CaDecon: warning for rectified input. A trace that is non-negative with at
  least a fifth of its samples exactly 0 (the baseline quantile the chain uses)
  is clipped at zero or already denoised: cala traces from a live run (no
  Extract), or Minian/CaImAn `C`. That is not a supported input. The solver now
  reports `rectified_input` per cell (JS result; Python `SolveTraceResult` and
  the `py_indeca_solve_trace` diagnostics tuple gain a fifth element, and
  `solve_trace` raises a `UserWarning`). The CaDecon app checks the same rule
  when the data loads (shared import store, `rectifiedInputCells`), so the
  banner with the number of affected cells and the fix, and the marker in the
  cell selector, appear before any run; after a run the Trace Inspector also
  notes each affected cell. Run Extract
  and export for CaDecon in cala (signed traces, see below), or use `C + YrA`
  from Minian/CaImAn. Detection and warning only: the preprocessing and every
  solver output are bit-identical to before.

- Cala: signed (unclipped) traces. The trace solve clips at 0, so a quiet
  cell's trace sat at exactly 0 with half-rectified noise, which CaDecon's
  bandpass and rolling baseline turn into fake humps and spurious spikes.
  Extract now also returns each trace plus the residual's projection on the
  cell (`c + g/m` at the converged solution, CNMF's `C + YrA`): a zero
  baseline with symmetric noise, equal to the trace where the solve does not
  clip. The solve and the non-negative traces are unchanged bit for bit
  (`TraceEngine::set_signed`; JS `setSigned` / `lastSigned`). The export
  (format version 4) adds `traces_signed` next to `traces`, also in each
  session's file of a multi-session run, and **Export for CaDecon** writes
  the signed traces. Live runs (no Extract) keep the clipped traces only.
  `qc_eval --dump` writes `dump_signed.f32` and `traces_signed_gt.tsv`.
- Cala: **View results**. Any session in a project's table with a result gets
  **View results** (on its current result, and on every result under
  **Results**): the saved export opens read-only in the normal viewer, with the
  footprints and contours over the field of view, the QC table and colours, the
  selected cell's footprint and Extract trace, the History plots and event log,
  the stages that ran and the flat field. There are no stage controls; **Back
  to project** returns to the table. Exports of every format version open;
  parts an older one lacks say "not in this export". The file is read lazily
  (`ZipArchive` in `@calab/io`, ZIP64-aware), so a large export opens without
  being read whole. See `apps/cala/docs/projects.md`.
- Cala: export format 5. `fov_mean` (mean of the registered, preprocessed
  frames before background removal) and `fov_max` (max of the frames with the
  background floor removed), float32 [H, W], kept by Extract over every frame
  of the export's span (each session of a Joint run gets its own), and
  `flat_field_gain`, the gain map Extract divided out. `meta_json.fov_images`
  stores each image's fixed display range (from the bit depth, never from the
  pixels; see `apps/cala/src/lib/fov-display.ts`).

- Cala: Refine plots in the Run panel. The current or last Refine run is
  plotted over its replay: refines per minute, the median and 90th
  percentile of the footprint changes at each publish, and the share of
  cells refined so far. A comparison across runs shows refines per minute
  (Discover, Refine 1, 2, ...) and the median change per run, with the
  "Looks settled" hint under it. Ranges are declared and anchored at 0, as
  in the History plots. Each Refine run's `meta_json.stages` entry adds
  `change_p90`, `refined_share` and the `series` columns.
- Cala: animal projects. **Open animal project** opens an animal's folder of
  sessions as a project: a session table with each session's date, length,
  Discover / Refine / Extract status, shared cell ids and current result, and
  a run plan built from selected rows (**Chain selected**: one Joint run;
  **Run selected separately**), run group by group. Each run is written to
  `cala-results/runs/<run id>/` and indexed in `cala-results/cala-project.json`
  (schema version 1: sessions, append-only runs, results with a current flag
  and the id space their cell ids belong to), updated as each session
  finishes. The index is validated on read and rebuilt from the run folders
  when missing or damaged, including results trees written by multi-session
  runs before projects; renamed session folders are matched by start time
  and frame count. **Set current** picks an older result. Chrome and Edge
  list recent projects for one-click reopening. A folder of several animals
  is offered as one project per animal. See `apps/cala/docs/projects.md`.

- Cala: a split-half merge rule (`MergeRule::SplitHalf`,
  `qc_eval --merge-rule legacy|split-half`). A pair of
  cells whose footprints overlap less than half merges only when the
  held-out test accepts it _and_ the two cells' running footprint estimates
  have the same shape within their own split-half noise (the refine gate's
  `Î ≤ 0`, applied both ways on the union support). On static sims
  distinct-cell merges fall 64 % while 90 % of true-duplicate merges are
  kept, with P8, R8 and r_fp flat. On real data merges fall about 70 %,
  late merges about 80 %, and seed-to-seed Jaccard rises from .711 to .757
  (`tools/cala-eval/results/2026-11-13-merge-rule.md`); it is now the
  default (see Changed). Diagnostics: `qc_eval --merge-log` writes one JSON
  line per merge test.
- Cala: multi-session runs. Pick a parent folder and every recording folder in
  it (any depth; Miniscope V4 `date/time/My_V4_Miniscope/` and `msCam` layouts)
  becomes a session; **Multi-session run** and **Add session** build the list by
  hand. The list shows each session's frames, frame rate, size and recording
  start (from `metaData.json`), is ordered by start time (else by path), and can
  be reordered and trimmed. Sessions must share size and bit depth; a different
  frame rate is a warning. Two library modes: **Joint** (one library through
  all sessions, the same cell ids in each) and **Separate** (a library per
  session). The run is automatic (Discover, the chosen Refine runs, Extract) and
  writes each session's results when they are final to a `cala-results` tree
  next to the data that mirrors the session paths: `cala-export.npz`,
  `cala-session.json` and a run manifest `cala-run.json`. Chrome and Edge write
  into the folder (a new timestamped folder if `cala-results` exists); other
  browsers download one zip. Session boundaries are recorded in the event log
  and marked on the History plots and the cell trace; the engines call a
  no-op `onSessionBoundary` hook there. Boundary handling itself is unchanged.
  A single recording folder opens as before.
- Cala: recordings named `msCam0.avi, msCam1.avi, ...` (older Miniscope DAQ
  software), zero-padded (`msCam001.avi`) or with another prefix now open, not only
  `0.avi, 1.avi, ...`. Videos are grouped into numbered series per folder; a
  `behavCam` series beside `msCam` is skipped automatically, and when several
  plausible series remain the open screen lists them to pick from. Numbering
  warnings use the real file names. Files chosen individually open in natural order
  even when not numbered. `metaData.json` and `timeStamps.csv` are still read from
  the chosen series' folder.

### Fixed

- Cala: Refine no longer pauses at every library publish, and no longer slows
  as the run goes on. Each publish (every 100 frames) rebuilt the library's
  solve terms (the Gram and ring couplings of every cell pair) from scratch,
  although a Refine publish changes 2 to 5 footprints out of hundreds. On a
  4-session Samara Joint run (411 cells) that took about 200 ms of slow-worker
  time per publish, growing with the footprints, and Refine, which never drops
  a frame, waited for it: 704 pauses over 150 ms (161 s of a 479 s Refine). A
  rebuild now copies the pair terms of unchanged cells from the previous
  library and computes only those of changed cells, and the glow flattener's
  vertical pass skips all-zero columns (most of a canvas when the build
  filters a few footprints). Both are exact: library bytes, footprints and
  traces are bit-identical (new tests; `qc_eval` with a Refine pass writes
  byte-identical outputs). Same run: publish 197 ms to 36 ms
  mean, pauses 704 to 2, Refine 149 to 161 frames/s, flat over the run. The
  Refine plots now get the run's series at most 4 times a second (the tracker
  still takes every batch and the logged series is unchanged), so the main
  thread's cost per batch no longer grows with the replay.

- Cala: "frame N has non-finite pixels under cell M" no longer stops Refine or
  Extract. The cause was the trace solver diverging, not bad pixels: under the
  ring background, a large footprint at the FOV edge whose own moat fills its
  clipped ring kept a small positive curvature (`ã_iᵀã_i − s_i q_ii` at 1% of
  `ã_iᵀã_i`, with `s_i` = −116), while the same `s_i` scaled its ring couplings
  to its neighbours to ~10. Projected SOR then grew ~11x per sweep, the traces
  reached inf within one frame (the Discover residual read 4e30), and the next
  frame with missing pixels was filled with NaN, which the solve rejects. The
  rule that already took the self term out of the ring level when the
  curvature went negative now applies below half of `ã_iᵀã_i` (the cell's level
  comes from its ring without its own term), and a library read from bytes is
  repaired the same way, so libraries saved before the fix also solve. Seen in
  Joint runs on stitched sims in the browser; intermittent because the cell
  depends on the run's library. Other cells' terms are unchanged.

- Cala: a multi-session run whose results go to a zip download (no folder
  picked, or no File System Access API) no longer keeps every session's
  export in memory after the download until the next run starts (about
  65 MB per 10-minute session; 180 MB after a 3-session Joint run).

- Cala: sessions and projects pick only Miniscope folders, read from the
  Miniscope metadata. A behaviour camera writes the same numbered `.avi` files
  as a Miniscope, and discovery used to tell them apart by name only (a `behav*`
  folder or prefix): a camera folder named otherwise made the app ask which
  series to use, and a dual-Miniscope rig or a Miniscope folder renamed between
  days made the user pick one Miniscope kind and lost the others. Discovery now
  reads the experiment `metaData.json` (`"miniscopes"` / `"cameras"`), else the
  device's own `metaData.json` (`deviceType`, or an `ewl` field), and keeps only
  Miniscope folders; each Miniscope of a session is its own row. Without
  metadata it works by name as before, and the series chooser marks a folder
  it takes for a behaviour camera.

- Cala: Refine's QC. Refine runs no QC monitor, so after a Refine the Cell QC
  table still showed Discover's last snapshot: peak SNR over each cell's last
  60 s of Discover (the pre-#385 numbers), lower than the whole-session SNR
  shown after Extract. Refine now keeps its replay's traces (a trace file, as
  Extract does) and, before it reports done, recomputes the trace statistics
  over the whole recording with the same function as after Extract
  (`extract-qc.ts`), replacing the shown snapshot. While Refine runs the table
  still shows the previous numbers. If there is no room for the traces, or the
  replay solves other cells than it started with, Refine runs without the QC
  and says so in the console.

- Cala: exports now hold the run's History bins and event log
  (`history_L{k}`, `run_events_json`). The writer supported them since format
  2, but neither the Export button nor the multi-session and project runs
  passed them in.
- Cala: the app's slow loop now gets the fast loop's per-cell ring-background
  levels with each frame's traces, in Discover and in Refine. Before, the slow
  worker observed the traces only, so the ledger and the footprint statistics
  kept each cell's local background, and the app did not run the slow loop that
  `qc_eval` evaluates. `TraceEngine.lastBackground()` is new, and
  `SlowLoop.observe` takes an optional `background`. The measured effect of the
  mismatch is within run-to-run noise (`qc_eval --no-bg-levels`,
  `tools/cala-eval/results/2026-11-13-app-background-levels.md`).
- Cala: QC after Extract. Refine and Extract run no QC monitor, so the app
  showed and exported the QC of Discover's last minute: a clean cell that was
  quiet then failed on a low peak SNR, and in a Joint run every session's
  export carried the same QC (the end of the last session). After Extract the
  trace statistics (peak SNR, events, the low-SNR flag) are now recomputed on
  the extracted traces over the **whole session** (each session's own span in
  a multi-session export), with the monitor's own function; the pass rule
  (peak SNR ≥ 5, no likely duplicate) is unchanged. Every QC duration is now
  seconds × the recording's frame rate (`QcConfig::for_fps`; identical at
  20 Hz). On real data the whole-session SNR passes 70 of 71 cells that failed
  on Discover's last minute and ranks cells against Minian far better (AUC
  .64 → .80); see `tools/cala-eval/results/2026-11-13-qc-snr.md`.

### Changed

- Cala: the right-hand column is one row of tabs under a run strip. The strip,
  always in view, shows the stage running (Discover, Refine, Extract, or the
  setup), its progress and frame rate, pause and stop or cancel, and the
  session in a multi-session run ("Session 3/8"); idle, what ran last and the
  cell count. Below it: **Run**, **Cell**, **QC**, **History**, **Flat field**,
  **Timing**, **Raw file** and **Recording** (View results: **Result** in place
  of Run, no Timing or Raw file), one panel at a time with the column's whole
  height, so the cell viewer no longer competes with the other panels for
  room. Selecting
  a cell opens the Cell tab; the tab is remembered per viewer (localStorage);
  arrow keys, Home and End move between tabs (the shared `TabStrip` now has
  one tab stop and links each tab to its panel). Hidden panels stop drawing;
  Run, Cell and Raw file stay mounted to keep their state, and the QC table's
  sort and filter outlive its tab. The cell's Trace / Demixing tabs became a
  switch, so there is one tab row. A visual polish pass on the column: the
  tab labels share the panel's left edge, the trace overview draws a faint
  track for the whole session, the captions around the trace lose the margins
  that opened a band above the plot (it gains about 30 px), the cell's metrics
  stay beside their labels on a wide column, its captions keep a readable
  measure, and the cell header buttons and Run/QC checkboxes match the small
  controls and readouts around them.
  Line plots in the column (the cell's trace and Demixing, History, the Run
  tab's convergence and Refine plots) are sized by their width, 3.5:1 within
  140-260 px (`plotHeight`), instead of stretched to the panel: a tall axis
  is harder to read, and the spare height stays empty. The expanded History
  caps at 340 px.

- Cala: the tab uses about 0.3-0.5 GB less memory, with identical results.
  Measured on one 600 x 600, 17,878-frame Miniscope session (Discover,
  Refine, Extract): the tab's footprint averaged 2.14 GB and peaked at
  2.40 GB during Discover before; 1.66 GB and 1.95 GB now. On a 3-session
  Joint run (53,632 frames) Discover averaged 2.36 GB before and 1.88 GB
  now, Refine 2.52 GB and 2.13 GB. Three changes:
  the motion warm-up keeps its 200 filtered frames in one exact-size
  allocation each instead of one doubling `Vec`, whose reallocation left the
  motion worker's WASM heap (which never shrinks) at 370 MB instead of
  162 MB; a visit worker drops a tile's background basis after each visit
  (a pure function of the tile, rebuilt on the next visit) instead of
  ending up with every tile's, about 30 MB per visit worker; and workers
  release consumed buffers (visit jobs and results, raw batches for the
  flat field) at once with `ArrayBuffer.prototype.transfer(0)` instead of
  leaving them to the next garbage collection, which in workers with tiny
  JS heaps came rarely (dead buffers averaged about 200 MB across the
  workers). Frame rates are unchanged. Every thread that loads the WASM
  module now answers `globalThis.__calaWasmHeapBytes()` (its WASM heap
  size), for memory measurements over DevTools.

- Cala: Refine replays the recording pipelined. It used to keep at most one
  batch ahead of the slow loop, so the three pipeline workers ran one batch at
  a time (Refine at about half Extract's frame rate). It now keeps up to four
  batches ahead (`REFINE_SLOW_LEAD`); the forward pool of a Refine run never
  drops a batch (lossless `ForwardPool`), so the slow loop still observes
  every frame in order. In a Refine run with visit workers, a batch also gives
  way between frames while a visit is out, so visit results are applied and
  new visits handed out without waiting for the batch. Refine on the 600 x 600
  sim (2000 frames, M-series, Metal): 139–146 fps before, 152–165 after (with
  the idle-visit change, 177–180). Visits per frame are compute-dependent in
  the app; with this change a Refine run makes about 20–35 % more visits per
  frame than before (and more refines per run). Refine's per-run work thus
  depends on machine speed, as Discover's does (PI decision, 13 Nov 2026).
  Discover is unchanged.
- Cala: in a Refine run with visit workers, the tile visits that would not
  refine (every other visit of a tile: Refine makes no adds, merges or keep
  tests) are made by the slow worker when they are due instead of being
  shipped to a visit worker with the tile's whole reservoir. About half the
  jobs of a Refine run, and the slow worker's time to hand them out and apply
  them, are gone. The footprints are the same, bit for bit
  (`refine_makes_idle_visits_at_hand_out_without_changing_footprints`).
- Cala: the split-half merge rule is the default (`MergeRule::SplitHalf`).
  Two cells whose footprints overlap less than half now merge only when the
  held-out test accepts the merge and their measured shapes agree within
  their own split-half noise; a pair with a young cell (no split halves yet)
  is decided by the held-out test alone, as before. Distinct-cell merges fall
  64 % (static sims), 52 % (4× budget) and 67 % (motion), true duplicates are
  kept, and real seed-to-seed footprint agreement rises (Jaccard .711 →
  .757); false duplicate cells rise slightly (+1.3 to +2.4 per sim run, within
  noise). `qc_eval --merge-rule legacy` keeps the old rule
  (`tools/cala-eval/results/2026-11-13-merge-rule.md`).
- Cala: for recordings, "Extract after Discover" is now off by default, so a Discover, Refine, Extract flow no longer wastes an Extract run that Refine discards. After Discover the panel shows the Refine and Extract buttons with the hint "Refine to let footprints settle, then Extract final traces." Turning the option on keeps the old behaviour. Live streams are unchanged.
- Cala: opening a folder uses the File System Access picker (`showDirectoryPicker`, read-only) in Chrome and Edge, whose prompt says "view files" instead of the misleading "Upload N files to this site". Firefox and Safari keep the `webkitdirectory` input. The start page now says files are read locally and never leave the computer.

### Developer tooling

- Cala: `apps/cala/scripts/memory-measure.mjs` runs a recording through the
  app headless and samples the tab's memory over time per thread (JS heap,
  ArrayBuffers and WASM heap of the main thread and every worker over CDP,
  plus the renderer's and GPU process's footprint), then forces a GC and
  samples again. The results zip is a download into `--out`, never written
  into the data folder.

- cala-eval: `qc_eval` scores motion runs against ground truth in cala's
  registered frame. cala registers to its warm-up template, which sits 1 to
  3.3 px from the sim's tissue frame on the motion sims, and the GT was never
  moved. The offset is measured from cala's rigid records against the sim's
  true shifts (`<sim>/shifts.npy`, `export_gt_motion.py`; reported in
  `motion_offset.tsv`), and the GT footprints are moved by it before scoring.
  `size6_motion` P8/R8 go from .17/.18 to .89/.94; 10–14 px arms change by
  under .02 in P8/R8 and gain about .024 in `r_fp`. Rescored, no earlier
  paired conclusion changes (support rule, refine gate, merge veto). Also
  `--gt-offset none`, `--rescore RUN` (rescore a `--churn-log` run offline) and
  a `unit` column in `gt.tsv`
  (`tools/cala-eval/results/2026-11-13-motion-offset.md`).

## [2.17.0] - 2026-11-13

Web apps `v2.17.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala's slow loop now publishes a footprint refinement only when the change
exceeds the footprint estimate's own split-half noise, cutting late refines by
about a third with no loss in final quality. Two opt-in features arrive for
long sessions: windowed low-rank compression of the frame stream, and a
history review that searches the compressed history for missed cells.

### Changed

- Cala: the split-half refine gate is the default (`RefineGate::SplitHalf`,
  #365, #367). The slow loop's statistics path now proposes a refinement only
  when the change from the current footprint exceeds the estimate's own
  split-half noise (`Î > 0`), instead of the χ² disagreement test and
  `refine_min_change`. Late real-data refines fall 37 %, every quality gate
  holds and seed-to-seed footprint agreement rises (Jaccard .697 → .711). The
  reservoir path, absorbs and merges are unchanged. `qc_eval --refine-gate
legacy` keeps the old rule
  (`tools/cala-eval/results/2026-11-12-refine-gate.md`).

### Added

- Cala (opt-in, `?compress`): windowed low-rank compression of the frame
  stream (#307). Each 64 px tile is compressed per 600-frame window to its mean
  plus a low-rank factorization (randomized SVD, rank cut by lag-1
  autocorrelation) in a worker of its own. The factors are kept in browser
  storage (OPFS) for the session, and at the end of a run traces are
  back-filled from them. The run panel shows the compression readout. Off by
  default.
- Cala (opt-in, `?compress&review`): a history review that looks through the
  session's compressed history for cells the slow loop missed (#354). Every N
  compressed windows (`review=N`, default 8) a worker scans the factors, and
  candidates are added to the slow loop on probation like any add. It needs
  `?compress` and is off without it. The slow loop's visit wire format tag is
  now `VIS7`.

### Developer tooling

- cala-eval: `qc_eval` scale flags (`--cell-diameter`, `--psf-sigma`,
  `--flatten-sigma`, `--tile-px`, `--margin-px`, `--bin`), a
  `SlowLoopConfig::psf_sigma_px` field (default unchanged), and offline scale
  estimators (`fp_scales.py`, `probe_scale.py`) with the S2.4 M0 results
  (`tools/cala-eval/results/2026-11-12-scales-m0.md`, #366).
- cala-eval: the 5-pass real refine-only check of BasinSkirt
  (`tools/cala-eval/results/2026-11-12-skirt-stability.md` §5, #364).
- Dependencies: pyo3 0.30 for cala's Python bindings (#275), jsdom 31 (#362),
  lint and build toolchain patches (#361), CI action patch (#363).

## [2.16.0] - 2026-11-12

Web apps `v2.16.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala measures each footprint's extent from where its own light is significant,
which stops footprints from growing without bound and removes textured
artifact cells.

### Changed

- Cala: a footprint's pixel support is now measured where its own light is
  significant, in the single-peaked basin around its peak, with a skirt that
  carries the measured light on the rest of the statistics disk
  (`SupportRule::BasinSkirt`, #344). It replaces the ring rule as the default
  in the app and in `qc_eval`/`discover_eval`. In repeated refine-only passes
  footprints no longer run away (largest after 3 passes about 1.2k px instead
  of up to 320k px), and real-data texture stays at 0. `--support-rule rings`
  keeps the old rule for comparisons (`tools/cala-eval/results/2026-11-12-skirt-stability.md`).

### Developer tooling

- cala-eval: simulations use minisim 1.1.0, whose `detectable` flag is a
  matched-filter SNR over the footprint and the session (threshold calibrated
  where cala's cell size matches); sims' ground truth recomputed (#355).

## [2.15.0] - 2026-11-12

Web apps `v2.15.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala gains a History view of how a run evolves, from 5 minutes to 5 days, and
a simulated live stream for testing the live source. Cala's pipeline and
results are unchanged.

### Added

- Cala: a **History** view of how the run evolves, for runs from 5 minutes to
  5 days. One overlaid plot per group (Convergence in the Run panel; Scales,
  Imaging, Motion and Throughput in a new History tab, which can expand into
  the large area), each series on its own fixed range that steps up visibly
  and never shrinks; chips as legend, readout and selector; hover readout with
  clock time, click to pin a time, brush and zoom on a shared time window; an
  event lane (flat-field maps, pauses, gaps, warnings, range steps). It
  replaces the Motion, Flicker, Cells and Lag tabs and the Run panel's
  sparkline rows (#352).
- Cala: noise σ and background (FOV medians), registration quality, the share
  of flagged frames, flat-field updates, processing rate and live drops are now
  tracked over the whole run.
- Cala: the `.npz` export (format version 2) adds `history_L{k}`,
  `history_band_L{k}` and `run_events_json`, with a Python reading example in
  the USER_GUIDE.
- `@calab/compute`: `StreamHistory`, a bounded multi-resolution history over
  stream time (min/max preserved at every level; about 9 MB for 5 days).

- Cala: `npm run sim-stream -- <path>` streams a recording over the live-source
  WebSocket, so the live source can be tested without hardware. It takes a
  Miniscope AVI folder or a minisim recording (the sim directory, its `daq/` or
  its `daq/Miniscope/`), and has `--fps`, `--loop`, `--start`, `--frames` and
  `--port`; it prints the `ws://` address to paste into the start page. It is the
  existing `live-sim.mjs`, extended; its WebSocket framing now lives in
  `src/lib/live-sim-protocol.ts` with unit tests. The start page links to a new
  USER_GUIDE section, "Testing with a simulated stream" (#349).

### Changed

- Cala: QC snapshots are paced by stream time (once per second of recording),
  not wall time; the convergence history no longer drops spikes by thinning;
  the live counters no longer stop silently after 100k batches.
- `@calab/ui`: `sparkRange` takes a declared range only; the 98th-percentile
  auto-range is gone. History chips keep a fixed width while values change.

### Developer tooling

- Simulations at the real recording's cell size and blur (v3: about 10 px
  cells, edge blur about 1.4 px) plus 6 px and 16 px cell-size arms, with the
  calibration evidence (#351).

## [2.14.0] - 2026-11-12

Web apps `v2.14.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
A redesigned Cala screen: one large, zoomable field of view and a single
right-hand column for the run, the selected cell and the pipeline details.
Cala's pipeline and results are unchanged; CaTune and CaDecon look the same.

### Changed

- **Cala layout** (#347). One square field of view at full height (about
  750 px at 1440×900, against two panes of about 280 px before), with a view
  selector (Raw, Preprocessed, Motion-corrected, Bg removed, Residual), each
  with its own fixed display range and Re-fit. The right column holds three
  collapsible panels: Run (pass 1 and pass 2 progress and the convergence
  metrics on one time axis), Cell (the single-cell viewer) and Details (cell
  table, motion, flicker, flat field, timing and the other tabs). Narrow
  windows get a horizontal pass stepper. Cala has its own violet accent.
- The start page's live-source field starts empty and is marked optional.

### Added

- Zoom and pan on the field of view while it plays (wheel, +/−, Fit, 1:1,
  drag), with a minimap when zoomed in; zooming adds no pipeline work.
- Overlay modes Off, Contours (default), Footprints (filled full extent,
  opacity = value over the cell's peak, no threshold) and Both, with every
  colour-by mode and a fixed-scale legend. The residual heat map stays as an
  option.
- A full-frame Residual view (frame minus footprints times traces), computed
  only while it is shown.
- Shared UI components in `packages/ui`: tabs, segmented control, a generic
  progress bar, metric tile with sparkline and one `.panel-label`; CaDecon's
  progress bar and analysis tabs use them.

### Fixed

- Cala's raw-file frame controls wrap instead of collapsing to zero width in
  the narrower column.

## [2.13.1] - 2026-11-12

Web apps `v2.13.1`; the Python package `calab` is unchanged (`py/v0.5.0`).
A refreshed landing page built from each app's manifest, and a cleanup after
the Cala beta. No behaviour change in any app; Cala's default pipeline is
byte-identical to 2.13.0.

### Changed

- Landing page refresh. It now takes its colours, type and spacing from the
  apps' shared tokens (`packages/ui/src/styles/tokens.css`, inlined at build
  time), opens with a one-line statement of what CaLab is and a short "how the
  apps fit together" panel, and lists released apps as screenshot cards in a
  grid that fills by width, so more apps need no layout change. Each card has
  a Details button that expands its `longDescription` and `features`.
  Coming-soon apps move to a compact, unlinked "In development" list. The
  header links docs, the Python package, the changelog and GitHub; the footer
  links the release, citation and licence. The page is built only from each
  app's `calab` block, rendered by the new `scripts/lib/landing.mjs` (#345).
- New optional `calab.pipeline` field (`{ input, output, step }`): the app's
  line in the landing page's workflow panel. `step` is a coarse stage of use;
  apps with equal steps are shown together as alternatives (Cala 1; CaDecon
  and CaTune 2). Set for Cala, CaDecon and CaTune, with an
  empty placeholder in `apps/_template`; `check:apps-manifest` validates it.
- Cala's landing image is now a single clean footprint from a real run on the
  workshop recording (cell 168, QC pass), not a full-interface screenshot.

### Removed

- Cala: code of settled experiments, all opt-in and off by default, so the
  default pipeline is unchanged (byte-identical `qc_eval` output). The joint
  sufficient-statistics store (#329, #331: no measured gain; reading it made
  convergence worse), with `qc_eval --footprint-stats` and `--joint-shadow`;
  visit jobs no longer carry it (wire format `VIS5`). Cross-fitted footprint
  statistics and rank-1 fits (#326: no measured gain), with
  `qc_eval --crossfit`. `OnlineFlatFieldConfig::enabled` (the app turns the
  flat field off itself), six functions without callers, the `flatfield_eval` and
  `texture_eval` examples, and `qc_eval --ff-dump-maps` and `--no-flat-field`
  (use `--flat-field off`). Reproduce the removed experiments at a64cd09
  (#343).

### Fixed

- Docs: Cala user guide and README match the app (button names, Safari
  untested, turning the flat field off); `cala-eval` README lists every script
  and results note, and notes show the flags that actually ran; minisim pin
  updated to a version that reproduces the evaluation sims (#342).

### Developer tooling

- `qc_eval --passes N`, `--later-passes` and `--stats-half-life` for the
  repeated-pass and statistics-window probes, with results notes (#337, #339,
  #340).
- Dependency updates (#266, #336).

## [2.13.0] - 2026-11-12

Web apps `v2.13.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala is new, as a beta: a streaming, in-browser pipeline (Rust and
WebAssembly, WebGPU where available) that turns raw 1-photon Miniscope video
into somatic cell footprints and traces. It reads a Miniscope AVI folder in
place, finds and prunes cells while the recording streams by, and re-solves
every frame with the final cells in a second pass. It appears on the landing
page as Beta, with a user guide at `apps/cala/USER_GUIDE.md` (#335). No
breaking changes to the Python, WASM or bridge APIs of the existing apps.

### Added

- **Cala app** (#272 foundations; #277, #280 live preprocessing). Opens a
  Miniscope AVI folder from disk frame by frame (never uploaded, never loaded
  whole); frame rate from `timeStamps.csv` or `metaData.json`, not the AVI
  header.
- **Preprocessing and motion correction** (#273, #274, #279, #280). Hot
  pixels, global flicker, glow, line removal, background and noise maps; rigid
  motion correction with a motion trace. WebGPU motion correction (#297) with
  a CPU fallback; the status bar says which is in use. The browser WASM is
  built with SIMD (#306).
- **Online sensor flat field** (#327, #330). Estimated from the recording's
  own motion (first map after about 150 s, then refined about every 60 s), on
  by default, cached per device in IndexedDB. Removes the textured footprints
  caused by fixed sensor pixel gain moving with registration (on the workshop
  recording: textured cells 28 to 2–5, seed-to-seed agreement .63 to .68). A
  "trace follows motion" QC flag marks cells whose trace tracks the frame
  shift.
- **Streaming cell discovery and pruning** (#281, #282, #283, #286, #288). A
  slow loop finds cells with an evidence ledger, keep tests, splits, merges
  and pruning; a fast loop extracts traces (#278) and is never blocked by the
  slow loop. Tile visits run in parallel across workers (#304); the pipeline
  stages are spread over workers (#296).
- **Full-extent footprints with a modelled moat** (#314), and per-frame
  validity treated as missing data (#322).
- **Quality control** (#284, #289, #301). Online QC metrics; a convergence
  strip (stability plus churn); a cell table with pass/fail and flags;
  overlays and a residual map.
- **Pass 2 and export** (#298). Replays the recording with the final library
  so late-found cells have traces from frame 0; exports a self-describing
  NumPy `.npz` (traces, footprints, motion, flicker, QC, provenance) and a
  CaDecon-ready `.npz`.
- **Long recordings** (#290, #305, #308). Pass-2 traces stream to the
  browser's origin private file system, the export streams (ZIP64 for entries
  of 4 GiB or more), per-cell trace history shares a fixed budget, and
  long-run displays and metric histories are bounded.
- **Live source (experimental)** (#311). Streams frames from a WebSocket,
  with a simulator and export of live traces.

### Changed

- Display ranges are fixed, not auto-contrast (#300).
- The slow loop is frozen: experimental switches became configuration, off by
  default, with dead paths deleted (#318).
- Cross-fitted footprint statistics (#326) and the joint statistics store
  (#329, #331) are in the library, opt-in.

### Fixed

- Pass-1 pauses of 50–90 ms every half second: a library install now copies
  the solver's precomputed terms instead of rebuilding them (62 ms to 3.5 ms
  at about 400 cells; traces bit-identical) (#334).
- NaN-safe QC event scan and a ring self-term fix for a hang on halo
  simulations (#321).
- Slow-loop reservoir by frames per tile: fixes 0 cells at 2 MPix (#309).
- Keep-test failures counted only when the probe could have passed (#299).
- Pass 2 and the export fall back to memory when the origin private file
  system exists but cannot be written (WebKit) (#335).

### Developer tooling

- `cala-eval`: paired multi-seed evaluation harness, held-out score,
  footprint convergence metric, churn log, baseline reference numbers (#319,
  #323, #324, #328, #333).
- `cala-label`: blind labelling tool for candidate footprints (#317).
- Simulation arms with halo and out-of-focus cells (#320).

### Known limitations

- Beta. On a 20-minute recording a small share of footprints (up to about 1
  in 10) is still changing at the end of pass 1; the slow loop's decision
  rule is being reworked to settle them.
- Cell counts vary between runs and browsers (parallel scheduling in the slow
  loop); seed-to-seed agreement on the workshop recording is about .68.
- Somatic footprints only; no dendrites or neuropil.
- The cell library grows with recording length; gain stability across days
  is untested, and the flat-field cache assumes it.
- Safari has not been tested directly (Playwright WebKit only).

## [2.12.0] - 2026-11-06

Web apps `v2.12.0`; Python package `calab` `py/v0.5.0`. CaDecon counts spikes
by event mass at the recorded frame rate with one biological parameter, the
max firing rate (#269, building on #268), and solves the relaxed problem
exactly with an interior-point method that is about 12x cheaper overall and
up to 27x on slow indicators (#270). Breaking changes to the Python, WASM and
bridge APIs and to the community-submissions schema (migration 016).

### Changed

- **CaDecon: spikes are counted by event mass at the frame rate, with one
  parameter, the max firing rate.** No upsampling anywhere in the InDeCa
  path: the relaxed solve, chain, scoring and binarization run at the
  recorded rate and the output is an integer spike count per frame. Events
  are maximal runs of positive mass; an event's count is `round(mass / a)`,
  placed along its mass profile; `a` is the largest spike size whose
  chain-scored error is within one noise standard error of the continuous
  relaxed solution (the best-fitting size otherwise, see below). No sparsity
  penalty. The tent threshold search, the 300 Hz grid and the upsample
  factor are removed. Builds on #268 (Krisha Aghi).
- **CaDecon setting:** "Max firing rate (spikes/s)", default 300, replaces
  the upsample target. It is a ceiling on spikes per frame
  (`max(1, round(rate / fs))`) and sets the scale of the counts.
- **Per-cell diagnostics** in WASM and Python results: `cap_limited`,
  `no_size_fit`, `peak_outlier_ratio`, `dropped_spikes` (none changes the
  result); the Trace Inspector shows a short note when they apply.
- **CaDecon: the relaxed solve is exact and about 12x cheaper.** The
  per-trace relaxed problem is solved with a primal-dual interior-point
  method on the banded AR(2) operator (tens of Newton steps at any frame rate
  or indicator speed) instead of FISTA stopped at its first certificate
  check. It reaches the optimum FISTA only approaches, and removes the
  slow-indicator cost (12x less total time on the 42-dataset sweep, GCaMP6s
  at 60 Hz 27x; jGCaMP8f at 10-30 Hz is 10-40% slower). FISTA is
  kept for penalised problems and as the fallback (it fired in 1.8% of the
  evaluated cells, all GCaMP6s at 60 Hz and SNR >= 12). `iterations` in the
  results is now the Newton step count. Builds on #269.
- **CaDecon: spike size falls back to the best-fitting size.** When no size
  is within one standard error of the relaxed fit (the usual case once the
  per-frame cap binds), the size that fits the data best through the
  trace's own filter chain is used instead of the floor
  `busiest frame / cap`. On the 42-dataset simulated sweep, F1 vs the
  previous FISTA behaviour: fast indicators (jGCaMP8f) +0.00 to +0.09,
  GCaMP6s -0.016 to +0.003 pooled over firing regimes, up to -0.06 for
  bursting GCaMP6s at 30-60 Hz where the pipeline undercounts. Builds on #269.
- **CaDecon: default Max Iterations raised from 20 to 30.** With event-mass
  counting the kernel drifts smoothly to its fixed point and then converges
  sharply; on real data that took ~18 iterations, close to the old cap, and
  runs are now fast enough to afford the headroom.
- **Fixed:** the FFT batch route of the superposition scorer dropped repeated
  spikes in one bin.

### Breaking

- **Python:** `solve_trace(upsample_factor=...)` is now
  `solve_trace(max_firing_rate=300.0)`; `compute_upsample_factor` is removed;
  `SolveTraceResult` gains the four diagnostics; `s_counts` are per-frame
  integer counts. The bridge CaDecon config field `upsample_target` is now
  `max_firing_rate`.
- **WASM:** `indeca_solve_trace` takes `max_firing_rate` instead of
  `upsample_factor`; `indeca_compute_upsample_factor` is removed.
- **Removed:** the CaDecon "Noise-floor guard" setting, the Sparsity
  Comparison Overlay and the `noise_path` result field. The `noise_constrained`
  argument is gone from WASM `indeca_solve_trace`, Python `solve_trace` and
  the bridge; the noise model now always sets the one-standard-error size
  pick. The results export drops `noise_guard_active`.
- **Community submissions:** migration 016 replaces
  `cadecon_submissions.upsample_factor` with `max_firing_rate` (NOT NULL,
  in (0, 10000]); existing rows are backfilled as `upsample_factor` times the
  sampling rate.

### Known limitations

- The spike-size floor `busiest frame / cap` ties a cell's scale to one
  extreme relaxed frame (artifact-sensitive, and bursting slow-indicator
  cells undercount with the exact solve). Better floor options are an open
  question for a later release.
- The count scale follows the max firing rate: sparse cells overcount at the
  default 300 spikes/s; a cell-type-appropriate rate fixes this.

## [2.11.0] - 2026-11-05

Web apps `v2.11.0`; Python package `calab` `py/v0.4.0`. Rebuilds the InDeCa
pipeline in CaDecon (native-rate solve with a convergence certificate,
chain-consistent scoring and noise budget, about 2x faster threshold search),
adds a robust burst-based SNR shared by the simulator, CaTune and CaDecon, a
Dataset overview in both apps, and skips cells with missing samples instead of
failing their solves.

### Changed

- **Python API:** `calab.solve_trace` returns a `SolveTraceResult` with two
  more fields, `noise_var_processed` and `chain_noise_gain`. Attribute access
  is unchanged; code that unpacks it positionally into 7 names must be updated
  (#249).

- **CaDecon: "Noise-Constrained Sparsity" is now "Noise-floor guard".**
  Same setting and default (on); only the text changed, to say what it does:
  it acts only when the best-fitting spike train overfits the measured noise
  floor by more than 1 SE (measured SNR below about 8, +.02-.08 F1 there) and
  leaves the best fit untouched above that. The solver now returns a per-cell
  `noise_path` flag (WASM `indeca_solve_trace`), shown in the Trace Inspector
  readout, the Results scatter tooltip and footer, and the results export as
  `noise_guard_active`. The Python `solve_trace` tuple is unchanged (#253).
- **CaDecon** names which PVE ceiling is shown: the Trace Inspector reads the
  cell's own processed-space ceiling, the PVE-vs-SNR scatter tooltip reads the
  dataset-level ceiling curve at that cell's SNR (#254).
- **Simulator noise convention (default changed).** `NoiseConfig.snr` now
  means the measured SNR of each noisy trace (`NoiseConfig.reference =
measured_snr`): the same burst-based metric users run on real data. The old
  `max(clean)/snr` convention gave 13–21x more noise per spike to bursting
  cells than to sparse ones; it stays available as `reference = "peak"`.
  Preset SNRs were re-derived as typical real-data values (6f 30, 6m 22, 6s 50,
  8f 45, OGB-1 14) and the web simulator's noise levels became 200/60/30/15/8, plus Severe (5) and
  Extreme (4) (#247).
- **InDeCa solver** (CaDecon and Python `solve_trace`), all in the Rust core:
  - free-kernel estimation uses a Gram-matrix formulation, so each FISTA
    iteration no longer scales with trace length (#235);
  - the banded AR(2) kernel is evaluated as a first-order cascade in f64,
    removing time-constant drift at 300 Hz (#236);
  - the binarization threshold is picked from a fixed 200-level grid with a
    one-standard-error allowance, instead of the relaxed solution's own values
    (#237);
  - the scale loop is a fixed-point iteration (block-coordinate descent on the
    relaxed fit with a single terminal binarization) (#239);
  - candidate spike trains are scored through the same filter and
    rolling-quantile chain the trace went through, with an O(n) rolling
    quantile (#240); nested candidates are scored by exact superposition,
    avoiding a full FFT per candidate (#255);
  - the inner solve runs at the native rate with a dual-gap convergence
    certificate (#242);
  - the noise budget includes the rolling-quantile stage (#249); the result
    gains `noise_var_processed` and `chain_noise_gain`;
  - the kernel fit gets an amplitude and offset that match its own model
    (#243);
  - the trace is detrended before the bandpass to remove the FFT edge-wrap
    artifact (#241).

### Added

- **CaDecon** Dataset overview tab and a PVE-vs-SNR results plot (#250).
- **CaTune** shares the SNR metric with CaDecon, with a Dataset tab and a
  "By SNR" cell selection (#252).
- **WebGPU batched FISTA solver** (`packages/compute-gpu`) and a dev-only
  CaTune GPU backend (#238).
- **Robust SNR metrics** (`snr` module; WASM `snr_*`, Python
  `calab.measured_snr`, `noise_sigma_mad_diff`, `noise_level_nu`, `peak_snr`),
  after Krisha Aghi's derivation. Simulated cells report `noise_sigma` and the
  ground-truth diagnostic `snr_1ap`.
- **Drift-robust SNR.** The measured SNR reads its top slice and median on the
  trace minus a slow baseline (centred rolling 20th percentile over 60 s), so
  photobleaching no longer inflates it: pure noise with 5 % of F0 drift over
  30 minutes reads 2.67 (4.18 linear / 3.33 exponential before). The metric
  functions take the frame rate (`measured_snr(trace, fs)`, `peak_snr(trace,
sigma, fs, ...)`, `measured_snr_report(trace, fs, ...)`; WASM and Python
  likewise); the simulator's calibration uses the same detrending.
- **Demo SNR spread.** Web-simulator noise levels now give each cell its own
  SNR (uniform ±50 % around the level, the clean level exact), so the demo
  datasets show a spread instead of one SNR for every cell.
- **Event detection and the silent flag** (`snr::detect_events`,
  `snr::measured_snr_report`; WASM `snr_detect_events`, `snr_measured_report`;
  Python `calab.detect_events`, `calab.measured_snr_report`). Events clear a
  noise-derived floor (about 0.1 false events per pure-noise trace);
  `is_silent` is true when none does. The SNR stays the top-slice number, whose
  pure-noise value is about 2.7.
- **Simulated drift scale.** Drift amplitudes are fractions of the robust
  signal (top-slice of the clean trace) instead of max(clean), so drift
  relative to the noise no longer depends on the firing regime.
  `reference = "peak"` keeps the old scaling.

- **Right sidebar collapse button** in CaDecon and CaTune; the header
  "Sidebar" button shows when the sidebar is open (#261).

### Fixed

- **Cells with missing samples (NaN/Inf) are skipped** instead of failing
  every solve that touches them. CaDecon leaves them out of kernel estimation,
  the per-cell solves and the PVE fits, shows "Skipped: N missing samples" in
  the Trace Inspector and a skipped count in Results, and marks them
  `skipped_reason: "non_finite_samples"` in the export (the Python bridge
  passes it through). CaTune never auto-selects them and shows a skipped state
  if one is picked by hand. Previously each affected cell failed in every
  iteration and kept a placeholder fit at PVE 0 % (#262).
- **CaDecon** dataset overview ignores a stale in-flight run after a cache hit
  or reset (#263).
- **CaDecon** raster heatmap max-pools (after smoothing along time) instead of
  sampling rows and columns, so cells and brief transients are no longer hidden
  when they outnumber pixels (#248).
- **CaDecon** Trace Inspector draws Filtered and Fit on the Raw scale, so they
  no longer fall off-screen for raw-F input (#251).

### Internal

- CaDecon results-export test runs under jsdom with Node's TextEncoder (#245).
- Supabase edge functions import supabase-js via an npm specifier so the Deno
  lock is stable (#246).
- Dependency bumps for npm, Cargo and GitHub Actions (#244, #234, #230).
- Pre-release cleanup: the superseded upsampled InDeCa scale loop and duplicate
  solver tests removed (output bit-identical), CaDecon's unused drill-down
  panel and per-iteration debug snapshots removed, dead CSS, exports and
  dependencies removed, and the dataset-overview store, ground-truth chart
  series and tutorial panel shared between CaTune and CaDecon (#256-#260,
  #263).

## [2.10.0] - 2026-10-23

Web apps `v2.10.0`; Python package `calab` unchanged (`py/v0.3.0`). Retires
CaRank from the site and adds the CaBaNA placeholder (#232), plus the CaTune
legend and residual fix (#223).

### Added

- **CaBaNA** (Calcium Behavioral and Neural Analysis) placeholder app,
  scaffolded from `apps/_template` and listed as "coming soon". It will relate
  neural activity to behavioral states with a cell x state x metric table and
  shuffle-based null distributions. It has no result schema and no bridge export

### Removed

- **CaRank** (`apps/carank`, `e2e/carank.spec.ts`): unused, with no plans to
  continue it. CaBaNA takes its place in the registries

### Fixed

- **CaTune** always draws the solver's working trace (raw minus the
  rolling-percentile baseline, bandpass-filtered too when the Noise Filter is
  on) in light blue, but the legend only listed it once the Noise Filter was
  enabled, leaving an unlabeled trace that could not be hidden. The legend now
  always lists it, as "Baseline-corrected" with the filter off and "Filtered"
  with it on, and the legend's "?" popover says this is the trace the solver
  fits. **CaDecon**'s Trace Inspector uses the same rule: "Filtered" only when
  the high-pass or low-pass filter is actually on
- **CaTune**'s Resid band is now the working trace minus Fit, as in CaDecon.
  It was Raw minus Fit, so it carried the rolling baseline the solver never
  saw and could look worse than the fit actually was

## [2.9.0] - 2026-10-03

Web apps `v2.9.0`; Python package `calab` `py/v0.3.0`. Phase 2 of the October
2026 codebase review: the structural work that makes adding a new web app a
single command.

### Added

- **CaTune** imports MATLAB `.mat` files, using the same trace-candidate rules
  as CaDecon: 1×1 arrays are never offered, a lone matrix among vectors is
  auto-selected, and the drop text and errors list `.mat` (#218)

- **Import** `.npy` files in float16, int64/uint64 (widened to Float64), bool
  and big-endian byte order now load; they used to be rejected (#213)

- **Python** version handshake for the bridge. Results from a web app carry
  `schema_version` (required) and `solver_version` (optional), checked with
  Cargo's caret rule against what the installed `calab` reads. An incompatible
  version raises `calab.BridgeVersionError` (and the app gets HTTP 409); a
  compatible but different one warns with `calab.BridgeVersionWarning`. The
  error says which side to upgrade. The solver version is the single `version`
  in `crates/solver/Cargo.toml`, exposed as `solver_version()` in WASM and as
  `calab._solver.__version__` / `calab._solver.protocol_version()` in Python.
  CaTune and CaDecon now send `solver_version` in their bridge exports
  (#212, #215)

- **Python** the bridge has an app registry (`calab._bridge.APPS`, one
  `AppSpec` per app slug), a generic `calab._bridge.launch(slug, traces, fs)`
  that `calab.tune()` / `calab.decon()` now wrap with unchanged signatures, and
  generic `POST /api/v1/results/{app}[/{array}]` routes. It reads the deployed
  site's `apps.json` (2 s timeout, fetched once per process), so a pinned
  `calab` follows renamed app paths and can tell you to upgrade for an app newer
  than itself; offline it falls back to the built-in registry.
  `CALAB_APPS_MANIFEST` points it at another manifest URL or turns it `off`
  (#212, #217)

- **Site** `apps.json`, a manifest of the published apps (id, display name,
  path, description, status, plus the release and commit), at the root of the
  GitHub Pages site. It is generated from each app's `package.json` `calab`
  block; `scripts/check-apps-manifest.mjs` fails CI and `build:pages` if it is
  missing or stale (#217)

- **Packages** `@calab/vite-config`: `defineCalabApp(appDir, { wasm })` is an
  app's whole Vite/Vitest config, so each `vite.config.ts` is three lines, and a
  root `tsconfig.app.json` replaces the per-app paths and references. App
  identity is `calab.id` in the app's `package.json`, injected as the build-time
  `__APP_ID__` and validated against a slug regex (#211)

- **Packages** `@calab/community-ui`, holding the community and auth widgets
  that used to be in `@calab/ui` (`AuthGate`, `CommunityBrowserShell`,
  `FilterBar`, `SubmitFormModal`, ...), plus the widgets hoisted from the apps:
  `SubmitForm` + `createSubmitFormFields`, `CommunityScatterPlot`,
  `FeedbackMenu`, `GroundTruthControls` and the submission payload builder
  (`buildBaseSubmissionPayload`, `toCommunityDataSource`) (#215, #218)

- **Packages** `createImportStore()` in `@calab/io` and the `@calab/ui/import`
  components (`ImportOverlay`, `FileDropZone`, ...): the import flow CaTune and
  CaDecon each kept a copy of. Shared app CSS moved to
  `@calab/ui/styles/app-global.css` and `app-controls.css` (#218)

- **Packages** `@calab/core/wasm` entry point: the solver adapter (`initWasm`,
  `Solver`, `solver_version`, the new `getSolverVersion()`, ...) is no longer in
  the `@calab/core` barrel, so importing types or math never bundles the WASM
  glue (#215)

- **Tooling** `npm run dev [app]` starts any app's dev server by directory name,
  `calab.id` or display name (default CaTune), running the WASM `predev` step
  that `npm run dev -w apps/<name>` skips (#217)

- **Tooling** `apps/_template` is now a minimal real app (auth callback,
  analytics session, import flow, chart, real test), and
  `npm run new-app -- <id> <DisplayName> [--wasm]` scaffolds a new app that
  runs, tests, builds and appears on the landing page and in `apps.json` with
  no further edits. CI runs the scaffolder end to end on every push (#219)

- **Tests** Playwright smoke test per app (`e2e/`), run against the production
  build in headless Chromium: CaTune's demo data solves, a CaDecon run reaches
  "Complete" and paints its raster, CaRank ranks an imported `.npy`, Admin's
  auth guard holds, and the landing page and `apps.json` list every app. Any
  console error, 4xx/5xx response or off-site request fails the test. Run with
  `npm run build:e2e && npm run test:e2e`; see `e2e/README.md` (#216)

- **Tests** degenerate-input sweeps over every FFI entry point: Rust
  (`solver_degenerate.rs`, `ffi_surface.rs`, and `proptest` property tests),
  pytest (`test_degenerate_inputs.py`, with an inventory test that fails if a
  new export is not swept) and WASM (`wasm-degenerate.test.ts`, against the
  real build). Parser tests cover every dtype, truncation at every byte, random
  corruption and zip/zlib bombs (#213)

- **CI** coverage: `npm run test:coverage` merges V8 coverage across workspaces
  and fails if a package drops below its floor (core, io, compute, community,
  ui, community-ui); the report is uploaded as `coverage-lcov`. New `e2e` job.
  `check:app-tests` fails if an app has no `test` script, which `npm test`
  would otherwise skip silently (#210, #216)

### Changed

- **Import** `.npz` and `.mat` decompression is capped at 1 GiB by default
  (`DEFAULT_MAX_DECOMPRESSED_BYTES`); larger archives throw
  `DecompressedSizeLimitError`. The `.npz` check runs on declared sizes before
  allocating, so a forged header is rejected up front, and `.mat` inflates in a
  stream that stops at the cap. `parseNpz` / `parseMat` take
  `{ maxDecompressedBytes }` to raise it. Parser error text no longer names
  CaTune or CaDecon (#213)

- **Community** a non-numeric "time since injection" or "imaging depth" is now
  dropped from a CaTune submission instead of being stored as `NaN` (#218)

- **CaTune** the λ legend in the community scatter plot reads `0` / `10`
  instead of `0.0e+0` / `10.000`, and when every point coincides the axis pads
  by 10% of the value (1 ms at zero) instead of collapsing (#218)

- **Python** bridge behaviour changes: a result payload without
  `schema_version` is rejected; the legacy routes (`/api/v1/params`,
  `/api/v1/results`, `/api/v1/results/activity`) accept results only for their
  own app (`/api/v1/params` on a CaDecon session now returns 404 instead of
  being stored and ignored); `BridgeServer(app=...)` rejects unknown slugs
  (#212)

- **Python** `calab.compute_lipschitz` raises `ValueError` for an empty, NaN or
  infinite kernel; it used to return `1e-10` (empty/NaN) or `inf` (#214)

- **Solver** biexponential fits reject a non-physical warm start: warm taus must
  satisfy `0 < tau_rise < tau_decay`, and the fast pair must be absent (both 0)
  or satisfy the same, else `ValueError` / a thrown `Error`. Feeding a previous
  fit back in always passes (#214)

- **Solver** `get_spectrum_frequencies()` always has the same length as
  `get_power_spectrum()`: empty with no trace or fewer than 8 samples (it
  returned `[NaN]`, or bins with no matching spectrum) (#214)

- **Supabase** analytics sessions validate `app_name` by shape, not by a list
  of apps: migration `015_app_name_slug_check.sql` replaces the `IN (...)`
  check with the regex `^[a-z][a-z0-9_-]{1,31}$`, and the `geo-session` edge
  function returns 400 for a malformed name. A new app's analytics no longer
  need a migration (#211)

- **CaRank** no longer ships the WASM solver: its `dist/` drops from 860 KB to
  348 KB (#215)

- **Community** importing `@calab/community` has no side effects. The auth
  subscription starts on `initCommunityStore()` (called in each app's
  `index.tsx`) or on the first `user()` / `authLoading()` read, so each app has
  exactly one auth subscription; CaRank, CaDecon and Admin used to open a
  second (#215)

- **Packages** `@calab/ui` no longer depends on `@calab/community`; an ESLint
  boundary keeps it that way. Code only one app uses moved into that app:
  CaTune's worker pool, worker protocol, export builder and export schema.
  There is one app-side `DataSource` (`'file' | 'demo' | 'bridge'`, in
  `@calab/core`) and one conversion to the stored vocabulary,
  `toCommunityDataSource` (#215, #218)

- **Tooling** ESLint 10, eslint-plugin-solid 0.18, Prettier 3.9 and Vitest 5
  (Vite stays on 7, TypeScript on 5). Dependabot updates these lint/build
  packages together in one `lint-build-toolchain` group (#210)

- **CI** the tag deploy now needs the same `rust`, `python`, `supabase` and
  `e2e` jobs as CI, not just the TypeScript checks, so a tag cannot deploy a
  commit CI would reject. `publish-python.yml` gains the `rust` job and a
  no-cancel concurrency group. The Pages output directory and upload path come
  from the repository name, so a fork or rename deploys correctly
  (#210, #216, #217)

- **Docs** README and CONTRIBUTING list `@calab/community-ui`,
  `@calab/vite-config`, `apps/admin`, `apps/_template` and `e2e/`, drop the
  path-alias instructions (packages resolve through `package.json` `exports`),
  and document Playwright, coverage and the e2e scripts.
  `python/docs/guides/bridge.md` documents the app manifest (#217)

### Removed

- **Tooling** the `dev:carank`, `dev:cadecon` and `dev:admin` root scripts; use
  `npm run dev carank` (etc.) instead (#217)

### Fixed

- **Python** `simulate_traces` could **abort the Python interpreter** (a Rust
  out-of-memory abort, SIGABRT; in the browser, a WASM trap) when given a huge
  `tau_decay_s` such as a units mistake, and overflowed on `fs_hz = 0` or an
  oversized cells × timepoints. Simulation input is now validated before
  anything is allocated, in both bindings, and raises `ValueError` / throws an
  `Error`. `tau_rise_s = 0` (NaN traces) and reversed taus (negative calcium)
  are rejected too, and extreme per-cell tau draws are clamped (#213)

- **Import** a 0-d `.npy` array counts as one element (it read as zero); a
  truncated last variable in a `.mat` file is reported instead of silently
  dropped; and corrupt `.mat` offsets raise "Not a valid .mat file" instead of
  a bare `RangeError` (#213)

- **Charts** dragging an edge of the trace overview's selection clamped against
  the total duration read at drag start rather than its current value (#210)

## [2.8.0] - 2026-10-02

### Added

- **Core** WASM ↔ native parity test. Until now no TypeScript test loaded the
  WASM build of the solver (all of them mock it), and nothing compared its
  output with the native build. `packages/core` now loads the real
  `crates/solver/pkg` through `initWasm` and asserts it reproduces the native
  golden fixtures in `python/tests/fixtures/` — same iteration counts, and
  kernel, filtered trace, solution, baseline and reconvolution within
  `atol=rtol=1e-4` (observed max difference 1.4e-5). The fixtures README now
  lists all five fixtures and the tolerances each consumer actually uses; the
  CaTune `smoke.test.ts` is renamed to `kernel-shape-roundtrip.test.ts`, which
  is what it tests

### Changed

- **Tooling** `npm run typecheck` now discovers every `apps/*` and `packages/*`
  project instead of a hardcoded list. `ensure-wasm` checks up front for
  `cargo`/`wasm-pack` and prints install steps. `rust-toolchain.toml` requests
  the `wasm32-unknown-unknown` target. Added `dev:cadecon` / `dev:admin`, and
  the setup docs now list the real prerequisites (Rust + wasm-pack are required).

- **CI** tokens are read-only by default (Pages/OIDC grants only on the jobs
  that publish). Superseded CI runs are cancelled. Clippy covers all targets
  and the `pybindings` feature set. Dependabot is enabled, and its first
  round of safe bumps is merged: GitHub Actions majors (checkout, setup-node,
  setup-python, cache), serde patches, `@types/node` 26 and jsdom 30
  (#195, #198-#203, #206)

- **README** the "no data upload" claim now states precisely what is collected:
  trace data never leaves the browser, anonymous usage analytics are collected
  via Supabase, and community sharing is explicit and opt-in

### Fixed

- **Solver** the FISTA solve depended on how often the UI polled the fit.
  The display getters (`get_reconvolution`, `get_reconvolution_with_baseline`,
  `get_baseline`) overwrote the scalar baseline that `step_batch` adds into the
  residual, and CaTune (which always subtracts a rolling baseline, so the solver
  never re-estimates it) polls those getters every 100 ms. Results therefore
  varied with wall-clock timing, and `load_state` restored the leaked value so
  warm and cold starts disagreed. The display baseline is now a separate,
  display-only EMA; the solver's baseline is pinned to 0 for filtered traces.
  **CaTune deconvolved activity can change** slightly versus earlier builds;
  results are now deterministic for a given trace and parameters

- **Python** `run_deconvolution_full` (and `deconvolve_single`/`deconvolve_batch`)
  returned `baseline` and `reconvolution` relative to the internally
  rolling-baseline-subtracted trace, contradicting the `DeconvolutionResult`
  docs. They are now in the input trace's frame: `reconvolution` is the full
  model fit including the removed slow baseline, and `baseline` is in input
  units (≈ the offset for a trace with a constant DC offset). **`baseline`
  values change** for any trace with a non-zero floor; `activity` is unchanged.
  Also: list input is accepted and non-1-D/2-D input raises a clear
  `ValueError` (was `AttributeError`); a missing compiled extension raises an
  `ImportError` explaining how to install or build it; the long-running solves
  release the GIL; and the `refine` (`fit_biexponential`) and `box01`
  (it keeps the L1 penalty; use `lam=0` for the pure box) docs now match the
  code

- **Solver** invalid input no longer traps the WASM module or panics the
  Python extension. A single validation layer (`crates/solver/src/validate.rs`),
  shared by both bindings, rejects non-finite traces/arrays, `fs <= 0`,
  `tau_rise >= tau_decay` (FFT and banded modes previously built opposite-sign
  kernels), negative `lambda`, `upsample_factor = 0`, negative or overflowing
  trace lengths, `kernel_length = 0`, and kernels above 2^20 samples (which
  used to abort on allocation). Also fixed: a longer kernel set after
  `set_trace` in FFT mode panicked on the next `step_batch`; toggling HP/LP after
  an `apply_filter` on a same-length trace reused the stale gain curve; an empty
  threshold search reported a NaN baseline; realfft errors `unwrap()`ed instead
  of propagating. **JS:** `Solver.set_params`, `Solver.set_trace`,
  `Solver.step_batch`, `indeca_solve_trace`, `indeca_estimate_kernel`,
  `indeca_fit_biexponential`, `indeca_compute_upsample_factor`, `seed_trace`,
  `simulate_traces` and `get_simulation_presets` now throw on invalid input or
  serialization failure instead of trapping or returning `null`. **Python:** the
  same cases raise `ValueError` (numerical failures `RuntimeError`)

- **Solver** `set_params` spent O(K²) on a direct DFT to compute the Lipschitz
  constant (~0.7 s at K≈13.8k kernel samples). For the non-negative kernels the
  solver builds, `max|H(ω)| = H(0)`, so `L = (Σh)²` is now computed in O(K); the
  DFT remains the fallback for kernels with negative taps

- **CaTune / CaDecon** a solver worker whose WASM failed to initialize only
  logged to the console, so its jobs queued forever: CaTune cells showed
  "solving" indefinitely and a CaDecon run never finished. Workers now report
  init failures to the pool, which also handles `onerror`/`onmessageerror`. A
  failed worker's in-flight job fails; a worker that dies after starting is
  replaced once. If every worker dies, all pending jobs fail and the app shows
  an error message. Disposing the pool now settles in-flight jobs as cancelled
  instead of leaving their callers waiting

- **CaDecon** a run could get stuck or finish with made-up numbers. Any
  exception in the run loop left the run state at "running" with no message.
  A Reset while stopping could let the abandoned loop resume and dispatch onto
  a disposed pool. If every solver job failed, the run quietly fell back to
  τ_rise=0.2 s / τ_decay=1.0 s and reported "complete". The run now always ends
  in a terminal state. A new **error** state shows the reason under the run
  controls, and the pool is disposed on every exit. A run aborts when more than
  half of any phase's jobs fail; smaller failure counts are shown as a warning.
  Reset during a run (including while stopping or paused) abandons it cleanly.
  The trace/kernel FISTA settings are now read once at run start like every
  other run parameter, and Stop during the seed traces no longer runs the seed
  kernel phase first

- **CaTune, CaDecon** the residual trace in the zoom charts subtracted two
  independently min/max-downsampled series, so once a window held more than
  2× the chart's bucket count (>1200 samples in the CaDecon Trace Inspector;
  high sampling rates or zoomed-out CaTune cards) it paired one series' bucket
  minimum with the other's maximum and drew spurious residual spikes. The
  residual is now computed at full resolution and downsampled afterwards. The
  band layout and residual math shared by both charts now live in
  `@calab/compute` (`computeBandLayout`, `scaleToBand`, `residualBandSeries`)

- **Charts** `downsampleMinMax` emitted `Infinity, -Infinity` for a bucket with
  no finite sample (e.g. an all-NaN stretch), breaking uPlot's autoscale. Such
  buckets are now `null` gaps; non-finite samples are skipped within mixed
  buckets and returned as `null` when no downsampling is needed

- **Import** the partial-NaN validation warning claimed "CaTune will skip NaN
  values during deconvolution"; nothing skips them. It now says the solver does
  not support NaN/Inf samples, that affected cells will fail to solve, and to
  interpolate over or remove them before importing. It remains a warning, so
  files whose other cells solve still import

- **CaTune** moving a parameter slider orphaned every cell's in-flight solver
  job instead of cancelling it: the job ran its full quantum, its result was
  discarded, and with more cells than workers the orphans queued ahead of the
  fresh jobs. On initial load every cell's first quantum was also solved twice.
  Superseded jobs are now cancelled on the first tick of a parameter change,
  and the parameter watcher no longer fires on mount

- **CaDecon** the bi-exponential kernel fit reported **cold-grid preset values**
  for `tau_rise`/`tau_decay` instead of measured ones. `golden_bracket` returned
  the midpoint of its narrowed interval — a point it never evaluated and never
  compared against the value it was asked to improve — so on the non-unimodal
  two-component objective a refinement step could move uphill,
  `golden_section_refine` drifted, `refine_candidate` discarded the whole
  refinement, and the raw grid node was reported. The next iteration warm-started
  from that node and repeated. `golden_bracket` now seeds from the incumbent,
  tracks the best point it actually evaluated, and can never return worse than
  its input; the fixed 10 iterations become a relative-width tolerance.

  **Reported time constants change.** Measured against synthetic ground truth,

  recovered `tau_decay` error improves from 0.5% to 0.0% on the single-component

  fixture and 0.4% to 0.05% on the two-component fixture. For values falling

  between grid nodes the pre-fix error reached 12.88% (the grid's worst case);

  results produced before this release are quantised to the 20 cold-grid nodes

  and are not comparable with results produced after it (PR #176)

- **CaDecon** `tau_rise` refinement was not clamped to the grid's upper bound,
  unlike every other refined coordinate, so a warm-started value could compound
  past the 0.5 s ceiling the grid searched (PR #176)

- **CaDecon** the log-scaled asymptote axis could hang mid-render. uPlot's
  `logAxisSplits` can loop without terminating on valid bounds — crossing a
  decade sets a non-canonical increment that is missing from its internal
  decimal map, the tick then rounds to zero, and the loop never exits — throwing
  `RangeError: Invalid array length` and killing the page. Replaced with a
  bounded `logSplits` (PR #176)

### Security

- Resolved all 22 `npm audit` findings (2 critical, 12 high) with in-range
  updates, including vite 7.3.6 (dev-server path traversal) and seroval (Solid
  transitive). Bumped solid-js 1.9.15, valibot 1.5, @supabase/supabase-js 2.117,
  driver.js 1.8, vitest 4.1, eslint 9.39.5, typescript-eslint 8.71; root
  `package.json` now declares `engines.node >= 22`

- **Supabase** the community `catune_submissions_public` and
  `cadecon_submissions_public` views (migration 010) run with their owner's
  privileges and are auto-updatable, and Supabase's default privileges grant
  `anon`/`authenticated` ALL on new views, so anyone holding the public anon key
  could insert forged submissions or rewrite/delete every submission through
  them, bypassing RLS. Migration 011 revokes everything but `SELECT` on both
  views. The RLS test harness now mirrors Supabase's real default grants, and
  `assert_denied` requires a specific SQLSTATE instead of accepting any error

- **Supabase** anonymous-auth visitors (every app signs in anonymously at load
  for analytics) carry the `authenticated` role and could post community
  submissions without ever entering an email. Migration 012 requires
  `is_anonymous = false` in the JWT for submission inserts; `subscribeAuth`
  and `AuthGate` now treat anonymous sessions as signed out, so the email
  sign-in prompt is shown

- **Supabase** clients could insert `analytics_sessions` rows directly and
  choose `country_code`, `region`, `is_anonymous`, `created_at`, and rewrite
  any column of their own sessions. Migration 013 makes the geo-session edge
  function the only way to create a session, restricts client updates to
  `ended_at`/`duration_seconds`, and caps each session at 500 events

- **Supabase** submission columns other than the kernel parameters were
  unvalidated server-side: negative counts, `NaN`/`Infinity` floats, unbounded
  text, and an unbounded `extra_metadata` that is republished to every visitor.
  Migration 014 adds length caps, two-sided finite range checks, an ORCID
  format check and a 4 KB `extra_metadata` cap, and aligns CaTune's
  `lambda`/`sampling_rate` minimums with the client. Constraints are added
  `NOT VALID`; existing rows must be checked and the constraints validated
  manually

## [2.7.2] - 2026-08-27

### Fixed

- **Community** the simulated indicator is now recorded on submission so the
  demo filter matches (PR #177)

### Changed

- CI builds abi3 wheels for the Python package, repairs the publish matrix, and
  smoke-tests the result (PR #175)

## [2.7.1] - 2026-08-21

### Added

- **CaDecon** MATLAB `.mat` file import — `parseMat` in `@calab/io` lets the
  CaDecon GUI accept `.mat` alongside `.npy`/`.npz` (PR #170)
- **CaDecon** results export — a download button producing a `.zip` containing
  the activity traces (`.npy`, `.npz`, or `.mat`, matching the input file type)
  and a JSON of run parameters, enabled once a run completes (PR #172)

### Fixed

- Solver: use `isolate_lowest_one` in the Fenwick tree update (PR #171)
- **CaDecon** trace-array selection is now meaningful for `.mat` imports (PR #170)

## [2.7.0] - 2026-07-23

### Changed

- **CaDecon** kernel-RMSE convergence metric and reworked asymptote dashboard —
  convergence is tested on the peak-normalized RMSE between successive
  iterations' bi-exponential kernels, which avoids the previous
  (peak time, FWHM) delta's over-sensitivity to jitter on the poorly-constrained
  rising edge (PR #169)

## [2.6.0] - 2026-07-08

> Covers every change since `v2.5.0` (PR #168).

### Added

- **CaDecon** noise-constrained sparsity — an optional `noise_constrained`
  spike-inference mode that picks the binarization threshold as the sparsest
  spike support whose residual still reaches the data-derived noise floor,
  instead of the fit-maximizing threshold. Knob-free and off by default;
  suppresses spurious low-SNR spikes. Exposed through the WASM solver, the
  CaDecon UI, and the `calab.solve_trace` Python binding (PR #168)

## [2.5.0] - 2026-07-08

> Covers PRs #153–#167 (all merged 2026-07-08).

### Added

- **CaDecon** bi-exponential fit outcome surfaced as `FitMode`
  (`TwoComponent` / `SlowOnly` / `Degenerate` / `Empty`) on the kernel result;
  Python `fit_biexponential` now returns an 8-tuple (trailing `fit_mode` string)
  and `BiexpFitResult` gained a `fit_mode` field; KernelDisplay warns when
  subset fits are degenerate (PR #162)
- **CaDecon** convergence redesign — converge in kernel **shape space** (peak
  time + FWHM asymptote) with median-tail kernel selection and both filters on
  by default (PR #154), plus an **asymptote dashboard** charting the four
  convergence signals (PR #155)
- Shared uPlot chart primitives in `@calab/ui/chart` — colorblind-safe
  Okabe-Ito palette (`TRACE_COLORS`, `GROUND_TRUTH_COLORS`, `KERNEL_FIT_COLORS`,
  `METRIC_COLORS`, `subsetColor`), viridis colormap (`VIRIDIS_LUT`,
  `viridisRGB`/`viridisCss`), tick math (`niceTicks`), and axis/cursor/range
  helpers (`chartAxis`, `labeledAxis`, `syncCursor`, `safeRange`) (PRs #158, #159, #160)

### Changed

- **CaDecon** raster overview uses the shared viridis colormap and drops the
  intensity colorbar (activity is assumed to span 0→full; absolute values are
  not meaningful) (PR #159)
- `calab-solver` tuning-constant hygiene: introduced `SeedConfig`, shared
  `baseline::DEFAULT_BASELINE_QUANTILE`, and a named `BASELINE_EMA_WEIGHT`;
  deduplicated the bi-exponential fast-component grid bounds so the grid search
  and golden-section refinement cannot drift (no behavior change) (PR #163)
- Tooling: ignore local Python virtualenvs `.venv*/` (PR #156)
- Documentation: reconciled repo docs with the CaDecon review series (PR #164),
  aligned the CaDecon tutorials with it (PR #165), and backfilled the changelog
  from git history (PR #167)

### Fixed

- `calab-solver` FFI boundaries (WASM and PyO3) reject non-finite (NaN/Inf)
  input traces with an explicit error instead of returning garbage results
  (PR #161)
- Solver: banded AR(2) forward model aligned via a one-sample source delay so
  the reconvolution matches the double-exponential kernel (PR #157)
- CaDecon: correct per-subset kernel attribution + init/variance robustness
  (PR #153)

## [2.4.0] - 2026-03-20

> Covers the entire 2.4.x line (PRs #99–#152). Reconstructed from git history;
> closely-related PRs are consolidated into single bullets for readability.

### Added

- **`calab` Python package** — CaDecon Python bridge with config, autorun,
  progress, and auto-export (PRs #108, #109); headless-browser batch mode +
  InDeCa PyO3 bindings (PR #110)
- Shared Rust **simulation module** producing synthetic ground-truth traces,
  exposed to both Python and WASM (PR #113)
- Solver: peak-seeded initial-kernel auto-estimation (PR #103); an independent
  fast component in the bi-exponential fit (PR #105); a `skip` parameter for
  bi-exponential fitting (PR #99)
- Migrated the kernel parameterization from (tau_rise, tau_decay) to
  (t_peak, FWHM) (PR #104)
- CaDecon tutorial set (PR #151)
- Draggable minimap edges on the trace overview (PR #145)
- Sphinx + ReadTheDocs documentation site for the Python package (PR #115)

### Changed

- Performance: CaDecon iteration hot paths (PR #107); solver
  cleanup/dedup/optimize (PR #106); snappier Peak/FWHM slider drag (PR #134)
- Tooling: ESLint/Prettier/lint-surface cleanup (PR #120); prune unused exports
  and internalize test-only surface (PR #125); bump GHA for Node 24 and clear
  reactivity lint (PR #133); gitignore the whole `.claude/` directory (PR #135)
- CI: Rust + Python lint/type jobs, a build matrix, and SHA-pinned actions
  (PR #124)
- Tests: smoke / export-roundtrip / sub-frame-timing / warm-start quick-wins
  (PR #127); CaDecon iteration-manager state transitions (PR #128); iteration-
  store & multi-cell-store reactivity (PR #129); geo-session edge function +
  RLS policy matrix (PR #130); bridge timeout & mid-run crash detection (PR #131)
- Documentation: separated CaTune and CaDecon into dedicated guides (PR #117);
  promoted CaDecon to stable + root README update (PR #118); reviewed/improved
  all Python docs (PR #116)

### Fixed

- Address pre-merge audit findings — WASM drift, RLS PII, FFI panics, config,
  tests (PR #150)
- Solver: corrected a binning-induced time offset in iterative kernel fitting
  (PR #102); golden-section refinement bug fix (PR #147)
- CaTune: GT marker alignment + spectrum/zoom-window perf sweep (PR #142);
  repair tutorial highlighting after the Peak/FWHM migration (PR #143)
- Headless: prevent resource leaks on browser start/close failures (PR #121)
- Logic + UX polish — tau constraints, bridge errors, reactivity (PR #126)
- Community: show bridge/training submissions and hide demo presets under
  User data (PR #152)
- CI deploy: bump the install-action pin to fix a wasm-pack 404 (PR #148)

### Security

- Hardened the bridge URL, added localhost bridge auth, and secured the
  geo-session edge function (PR #122)
- Locked down analytics row-level security (PR #123)

## [2.3.0] - 2026-02-26

> Covers the entire 2.3.x line (PRs #85–#96). Reconstructed from git history.

### Added

- **CaDecon** — a new app for automated calcium deconvolution (the InDeCa
  algorithm) that estimates the kernel and deconvolution parameters directly
  from the data, no manual tuning required: app scaffold + data loading +
  subset UI, the InDeCa compute engine with warm-start, visualization / QC
  distributions / drill-down, community-database integration, and ground-truth
  overlay (PRs #85, #86, #87, #88, #90, #91)
- Usage analytics extended to track CaDecon submissions (PR #93)

### Changed

- CaDecon left-sidebar layout/UX (PR #89); convergence-UI improvements and
  kernel-estimation groundwork, including rise-time-collapse mitigation (PR #94)
- CaTune: log-scale DualRangeSlider, card-grid fix, tutorial baseline docs (PR #96)
- Performance: FISTA pipeline (SIMD, loop fusion, Fenwick baseline) (PR #92)

### Fixed

- Solver: alpha/PVE double-counting and energy-pooling correctness (PR #91)

## [2.2.0] - 2026-02-23

> Covers the entire 2.2.x line (PRs #65–#84). Reconstructed from git history.

### Added

- **`calab` Python package** greatly expanded — PyO3 bindings, CaImAn/Minian
  loaders, browser bridge, and a CLI (PR #66)
- Community: DataSource tracking + bridge export button & heartbeat detection
  (PR #67)
- Solver: banded AR(2) O(T) convolution + box constraint (PR #78)
- Dynamic worker-pool scaling with a URL override (PR #77)
- Admin dashboard: analytics breakdowns and bulk moderation (PR #69)
- Chart/UX: transient-zone visual indicator (PR #81)
- Tutorials: Python Package tutorial (PR #68); Python syntax highlighting in
  code blocks (PR #75)

### Changed

- Moved the Rust solver to `crates/solver/` with dual WASM (`jsbindings`) /
  PyO3 (`pybindings`) Cargo features (PR #65)
- Replaced the export-to-Python page with a dismissible modal (PR #79)

### Fixed

- CaTune: minimap no longer pushes the zoom window off-screen (PRs #70, #82);
  clamp rise/decay sliders to prevent a negative kernel (PR #83)
- Analytics: reliable session-duration tracking via heartbeat (PR #84)

## [2.1.0] - 2026-02-20

> Covers the 2.0.8, 2.0.9, and 2.1.x patch line (PRs #58–#64). Reconstructed
> from git history.

### Added

- **Usage-analytics pipeline + admin dashboard** (PR #62)
- Shared **auth menu** in the header across all CaLab apps (PR #61)
- Community: highlight your own submissions in the scatter plot (PR #63)
- Comprehensive README files across all packages and apps (PR #58)

### Changed

- Made `@calab/community` app-agnostic (PR #60)
- Documentation: improved tutorial terminology and scientific accuracy (PR #59)

### Fixed

- Codebase-wide quality sweep — 26 fixes (PR #64)

## [2.0.6] - 2026-02-19

### Changed

- Extracted `FftConvolver` from Solver to enable split borrows in Rust WASM (PR #56)
- Replaced AR model reference with double-exponential time constants in CaTune description

### Fixed

- Consistent CaLab version display across all pages (PR #57)

## [2.0.5] - 2026-02-19

### Added

- Screenshots and version superscript to landing page (PR #55)

### Changed

- Extracted shared `Card`, `CardGrid`, and `Tutorial` components to `@calab/ui` (PR #54)
- Renamed package scope from `@catune` to `@calab` (PR #53)

## [2.0.4] - 2026-02-19

### Added

- Unit tests for `@calab/core` (~48 tests) and `@calab/community` (~22 tests) (PRs #48, #49)
- Shared `CompactHeader` component in `@calab/ui` (PR #50)
- `base.css` aggregate import for shared styles
- Glob-based `build-apps.mjs` and dynamic `combine-dist.mjs` for app auto-discovery (PR #51)
- App template (`apps/_template`) and `docs/NEW_APP.md` guide (PR #52)
- This changelog

### Changed

- Barrel exports trimmed to only externally consumed symbols (PR #47)
- CI build step uses `build:apps` instead of hardcoded app names

### Fixed

- `@calab/io` missing direct `valibot` dependency (phantom dep via `@calab/core`) (PR #47)

## [2.0.3] - 2026-02-18

### Changed

- Extracted chart logic to `@calab/compute` and shared CSS to `@calab/ui` (PR #46)
- Removed dead code — unused exports, signals, props, barrel re-exports (PR #45)
- Naming, import, and minor cleanup across monorepo
- Fixed 5 architecture boundary issues from codebase audit
- Optimized build pipeline and CI caching

### Fixed

- AR2 dt mismatch, ESLint rule override, CaRank missing memo (PR #45)

## [2.0.2] - 2026-02-18

### Fixed

- Capitalize app names in deploy URLs (CaTune, CaRank)

## [2.0.1] - 2026-02-18

### Fixed

- Bundle worker properly for production builds

## [2.0.0] - 2026-02-18

Major restructuring into a monorepo with reusable packages.

### Added

- `@calab/core` — WASM adapter, export schema, types (PR #42, #43)
- `@calab/compute` — worker pool, warm-start cache (PR #43)
- `@calab/io` — file parsers, validation, export (PR #43)
- `@calab/community` — Supabase DAL, submission logic (PR #43)
- `@calab/tutorials` — tutorial definitions, progress persistence (PR #43)
- `@calab/ui` — DashboardShell, DashboardPanel, VizLayout (PR #44)
- **CaRank** app — trace quality ranking with file import and SNR ranking (PR #44)
- Multi-app build pipeline with `combine-dist` script and base paths
- npm workspaces monorepo structure (PR #42)

### Changed

- Moved CaTune app into `apps/catune/` workspace
- Renamed Python package from `catune` to `calab`
- Renamed repo references from CaTune to CaLab
- Stabilized tooling and codified conventions (Prettier, ESLint, CI) (PR #41)

[2.6.0]: https://github.com/miniscope/CaLab/compare/v2.5.0...HEAD
[2.5.0]: https://github.com/miniscope/CaLab/compare/v2.4.10...v2.5.0
[2.4.0]: https://github.com/miniscope/CaLab/compare/v2.3.8...v2.4.10
[2.3.0]: https://github.com/miniscope/CaLab/compare/v2.2.7...v2.3.8
[2.2.0]: https://github.com/miniscope/CaLab/compare/v2.1.2...v2.2.7
[2.1.0]: https://github.com/miniscope/CaLab/compare/v2.0.6...v2.1.2
[2.0.6]: https://github.com/miniscope/CaLab/compare/v2.0.5...v2.0.6
[2.0.5]: https://github.com/miniscope/CaLab/compare/v2.0.4...v2.0.5
[2.0.4]: https://github.com/miniscope/CaLab/compare/v2.0.3...v2.0.4
[2.0.3]: https://github.com/miniscope/CaLab/compare/v2.0.2...v2.0.3
[2.0.2]: https://github.com/miniscope/CaLab/compare/v2.0.1...v2.0.2
[2.0.1]: https://github.com/miniscope/CaLab/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/miniscope/CaLab/releases/tag/v2.0.0
