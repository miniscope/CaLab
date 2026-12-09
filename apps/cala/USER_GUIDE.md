# Cala user guide (beta)

Cala turns raw 1-photon Miniscope video into cell footprints and traces, in your
browser. Open it at [calab.miniscope.org/Cala](https://calab.miniscope.org/Cala/).
It is a **beta**: the pipeline works end to end, and the limits are listed at the
bottom. Developer notes are in [README.md](README.md).

## What it does

- Reads a Miniscope AVI folder from disk, a batch of frames at a time. Videos are
  never uploaded and never loaded whole.
- Preprocesses the frames (hot pixels, global flicker, glow, line noise, background
  and noise estimates) and corrects rigid motion.
- Estimates the sensor's pixel-gain pattern (the flat field) from the recording's own
  motion and divides it out.
- Finds cells while the recording streams by, adds and prunes them as evidence
  accumulates, and extracts a trace for each.
- Lets the footprints converge with look-back and a Final settle during Discover (a
  live stream re-reads its past frames from the factors it compresses), then solves every
  frame with the final cell set (**Extract**).
- Shows quality-control indicators while it runs, and exports the result as NumPy
  `.npz` files.

## What you need

A **Miniscope recording folder**: a numbered series of `.avi` files, plus the sidecars
`metaData.json` and `timeStamps.csv` if you have them.

- Video names are `<prefix><number>.avi`: `0.avi, 1.avi, ...` (Miniscope V4 software),
  `msCam0.avi, msCam1.avi, ...` (older DAQ software), or another prefix of your own
  (letters, `_`, `-` or spaces). Zero-padded numbers (`msCam001.avi`) work, and files
  are sorted by number, not alphabetically. Gaps, repeated numbers and a series that
  does not start at 0 give a warning and still open.
- If the folder (or its subfolders) holds several series, such as the Miniscope's
  `img/` next to a behaviour camera's `behav/`, Cala picks the Miniscope from the
  metadata the Miniscope software writes: the recording's `metaData.json` lists
  `"miniscopes"` and `"cameras"`, and each device's own `metaData.json` gives its
  `deviceType`. Without metadata it goes by name: it skips `behav*` folders and
  prefixes and prefers `msCam` and unprefixed names. When it still cannot tell, it
  lists the series (name, file count, folder, and "behaviour camera" where it
  thinks so) and you pick one.
- `metaData.json` and `timeStamps.csv` are read from the folder of the chosen series.

- The frame rate comes from `timeStamps.csv`, else from `metaData.json`. The frame
  rate in the AVI header is ignored (real 20 fps files declare 60). The Settings tab's
  Recording section shows which source was used.
- With neither sidecar, the recording still opens, but Run is held until you set the
  **Frame rate override** (under the Data card's facts on the setup page, or in a config
  file): every duration in seconds is converted at that rate. Keep the metadata with your
  recordings.
- Files with a prefix (`neural_metaData.json`, `neural_timestamp.csv`) are recognised.
- Open the folder with the picker, or drop it on the page. **Choose individual files**
  is there for odd layouts: those files open in natural order (`clip 2` before `clip 10`)
  even when their names are not numbered like a series. Files are read locally and never leave your computer
  (unless you choose to share a recording, see [Sharing a recording](#sharing-a-recording)). In
  Chrome and Edge the picker asks permission to "view files" in the folder (read-only).
  Firefox and Safari show their own upload-worded confirmation, which is misleading:
  nothing is uploaded.
- **No recording at hand?** Where the start page shows **Try example recording**,
  it opens a real UCLA Miniscope V4 recording of mouse hippocampal CA1 (CC0, from
  [Dataverse](https://doi.org/10.25346/S6SGHPCZ)) straight from the web: nothing is
  downloaded first, and frames are fetched as the run reads them. It runs like a folder
  of your own, except that results download as zips (there is no folder to write to).
  It streams about 7 MB per second of recording, more at Max speed, so use a fast
  connection. It runs slower than files on your computer, by how much depends on your
  connection and where you are; the run screen's header says **Streamed from the web** with the download speed of
  the last 3 s. While it opens, the preview shows how many of its video files are open and how much has downloaded; the first open
  after nobody has used it for a while can take 10–20 s while the host fetches the files.
- The start page also has an optional live-source field (a WebSocket address, see the
  README). Leave it empty to work from files.

## Browser requirements

| Browser                | Status                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chrome, Edge (desktop) | Recommended. WebGPU motion correction when a GPU is available, and a save dialog that writes exports straight to a file you choose.                                             |
| Firefox, Safari        | Run the full pipeline with motion correction on the CPU (Safari itself has not been tested). Exports are built in the browser's private file system and handed to the download. |
| Any browser, no WebGPU | Motion correction falls back to the CPU. The rail's GPU line then shows **motion on the CPU** instead of **motion correction**. Throughput is lower; the method is the same.    |

Needed in any browser: WebAssembly, module Web Workers, and a folder picker
(`showDirectoryPicker` in Chrome and Edge, else `<input webkitdirectory>`). Several CPU cores help: cell discovery uses the spare
ones. If the browser has no origin private file system (OPFS), Extract holds its traces
in memory, up to 1.5 GB, and says so with an error when a recording does not fit.
Use a desktop browser; a laptop with enough free RAM for the cell library and a
few batches of frames is plenty.

## The screen

The field of view fills the left of the window, as tall as the window allows, with the
**Onsets** strip under it. The right-hand column has the **run rail** at the top, always in
view, and below it one row of tabs: **Run**, **Cell**, **QC**, **History**, **Compute** and
**Settings**, then **More ▾**, a menu of the diagnostics: **Correlation**, **Flat field** and
**Raw file**. While one of those is shown, the More tab carries its name. Each question you
have during a run has one place:

| Question                      | Where                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Is it working, how far along? | The rail's stage track and status line, with the run's buttons and any problem; the **Run** tab's steps for the detail                    |
| What is it finding?           | The field of view and Onsets; the rail's **Cells**; the **Run** tab's plots over the recording; the **Cell**, **QC** and **History** tabs |
| Is my computer coping?        | The rail's **Speed** and its CPU, Memory and GPU lines; the **Compute** tab for the Speed control, the workers and the time per frame     |
| What exactly did the run do?  | The **Settings** tab (settings used and the recording's facts); **Export** on the rail when the run is done                               |

The rail and the tab row never scroll, and the rail keeps one height through every
stage: only a problem (the alert line) or a run of several sessions (the session ribbon)
adds a row. Only the open
tab's panel scrolls, with a shadow at an edge that has more. One tab shows at a time, with
the column's whole height. Selecting a cell (in the field of view, the QC table or a
neighbour link) opens the **Cell** tab. The arrow keys move between the tabs (Home and End
to the first and last); on **More**, Down, Enter or Space opens its menu, Up and Down move
in it and Escape closes it. The app remembers the tab you were on. A 1024 px window keeps
the image and the column side by side (the column is at least 440 px wide). Narrower, or in
a portrait window, the page stacks the run rail, the image and the tabs, in that order, and
scrolls up and down (never sideways), so the run's state is at the top.

**Theme.** The three small buttons at the top right of every screen choose the colour
theme: follow the system (the default), light or dark. The choice is remembered in this
browser. The theme changes only the page around the image: the field of view keeps its
fixed display range and its overlay colours in both themes.

**Fun touches.** The sparkle button next to the theme buttons turns the app's small
moments on or off (on by default; remembered in this browser). They all come from the run
itself:

- every new cell arrives with a soft bloom at its place in the field of view;
- cell-count milestones (the first cell, 50, 100, 250, 500, 1,000) stand over the field of
  view for a moment, with how far into the recording they came, and pop on the Cells figure;
  so do convergence, the hand-over to Final settle and to Extract, and the end of the run;
- the dot after the Cala name beats with the cells while a stage runs (one beat per update
  with onsets, larger when more of them fire at once) and rests when idle;
- the stage track's running bar shines, its leading edge glows, and it throws embers while
  the run is fast (at its target, or above 150 fps unpaced); a finished stage gives off a few
  sparks and the next one lights up as it takes over;
- the footprint under the mouse gets a soft halo, and buttons lift a little on hover;
- at the end of a run, a **session portrait**: the footprints in your colour scheme (with
  Live activity, or no scheme picked, each cell coloured by how often it fired over the run)
  with the cell count, recording length, run time and most active cell, and **Save PNG**;
- the neuron on the start screen fires now and then, more often with the cursor near;
- the playful overlay colour schemes, and a few small surprises, which we leave for you to
  find.

None of them touch the data, the image's display range or any result, nothing makes a sound
unless you ask for it, and with the system's "reduce motion" setting the moments stay but
nothing moves.

**Run rail.** Above the tabs and always in view: is the run working, what is it finding,
is the computer coping. From top to bottom:

- **Stage track**: one bar in three segments, **Discover**, **Final settle** and
  **Extract**, each sized by how long it is expected to take and filling with its own
  progress in its own colour (Discover blue, Final settle plum, Extract orange). A waiting
  stage shows its pale tint, the running one has an edge in its colour, a finished one is
  filled with its colour and has a ✓ (green is kept for QC pass and other status), a stage
  that will not run (look-back off, Extract unticked, a live stream) is hatched grey, and
  one stopped by an error has a red outline and ✕. The hatched start of Discover is the
  setup (**Calibrating**, **Motion template**). Hover a segment for its exact frames and
  percent. In a run of several sessions a thin ribbon above it shows each session (done ✓,
  running, waiting) and "Session 2/3".
- **The status line under it**: where the running stage is and how long is left, for the
  stage and, while a later stage still waits, for the whole run (`frame 824 / 1,000 ·
Discover 26 s left · whole run about 2 min`; a live stream has no "/"). Times left are
  estimated from the current stage's speed. When the run is done it reads `frame 1,000 /
1,000 · finished · 1:00`, with the run time. Beside it are the run's only buttons: pause
  and **End Discover** (**Stop the live run** for a stream), **Stop Final settle**, **Cancel
  Extract**, and **Restart** (↻: run again from frame 0 with the same settings). When the
  run is done, **Export ▾** takes the buttons' place, before Restart; its menu opens with
  "Includes the run record" and has **Export (.npz)**, **Export for CaDecon** and **Config
  (.json)**. While an export runs, its progress (or a failure) is one line beside the button.
- **The alert line**, only while there is a problem: one line with an icon, in red for an
  error or amber for a warning, naming the worst one (the run's error, cell discovery's,
  the warning that cell discovery's frame memory is capped on a large sensor, or a warning
  about the recording such as a missing frame rate). Hover
  it for the full text; the full card is at the top of the **Run** tab.
- **Cells**: the cell count of the live library, with a sparkline of it along the run
  (the same left-to-right as the stage track). Its range starts at 0 and ends at the
  number printed beside it (10, 20, 50, 100, ...): it rounds up and never shrinks during a
  run. Beside the name, a mark and a word say where the cell set is: **waiting** (no
  cells yet), **still finding**, **converged** (a green ✓), **set frozen** during the
  Final settle, **final** once Discover's set is done. Hover for the reason, the library
  version and its lag.
- **Speed**: the running stage's speed now (Discover's frames per second, the Final
  settle's re-read rate, Extract's rate), on a fixed log scale from 10 to 500 fps. The
  black tick is the target (none at Max), the grey tick the floor (the slowest speed that
  still gains anything). It turns amber with ⚠ while Discover is held slower than your
  Speed setting to keep its visit rate up. A grey dash while paused and once the run is
  done.
- **CPU**: one square per CPU thread the browser reports (a meter above 32 threads), as
  many filled, in the running stage's colour, as cala's workers kept busy over the last
  second, and the figure ("5.8 of 18 busy", or "idle"). A browser cannot read other
  programs' load, so this is cala's own work only. **Memory** beside it: the WebAssembly
  memory of the page and its workers together, on a fixed 0 to 4 GB scale. It is not the
  tab's whole footprint (JavaScript heaps in the workers, transferred buffers and GPU memory
  are invisible to the page) and it never shrinks during a run; hover the ⓘ for these limits.
- **GPU**: the WebGPU adapter's vendor and architecture (**not exposed** where the browser
  hides them), then one chip per cala job that runs on it: **motion correction**, and
  **window compressor** when a recording's factors are compressed on the GPU. Without
  WebGPU the chip reads **motion on the CPU** (dashed), amber with ⚠ if WebGPU failed
  during the run; hover it for why.

The figures update at most twice a second; a grey dash means not measured. A live stream gets the Final settle and Extract after it
ends, on the factors it wrote. A recording's frames are compressed on the GPU while Discover runs (the GPU
route, by default; `?factors=gpu` asks for the same), and its Final settle reads those factors
when they are complete; when not it says "re-reads the file" with the reason. A recording's Extract
always reads the file (its line says "from the file"): traces solved on the factors shrink a cell's
weak events, so Extract never uses them on a recording or a Joint run. The factors stay for
**Show factors** until the next run that compresses. Without WebGPU or with too
little GPU memory the run reads the file and says why. When the GPU falls behind, Discover waits for it (at
most 30 s without progress, then the run reads the file). A GPU that makes Discover wait more than 10 % of its
time (judged after each window, from the third on, while the recording runs) gives its factors up, and the Run
panel and the export say "the GPU compressor made Discover wait N % of its time; the file is read instead". A
streamed recording (the example) keeps its factors however long Discover waits, so its settle does not download
it again (its Extract does). The export's `compress_wait_s` says how long Discover waited. `?factors=0` turns factors off for streams and
recordings: Discover only for a stream, and a recording's settle reads the file too.
`?factors=file` (experimental) compresses a recording's factors on the CPU instead. Look-back (at a Look-back level
above Off) runs inside Discover and re-reads frames rebuilt from the factors (the window still open from the compressor's frames), not the file; a live
stream's look-back does the same while it streams.

**Field of view.**

- **View** (toolbar): **Raw**, **Preprocessed** (hot pixels, flicker, glow and lines
  removed), **Motion-corrected**, **Bg removed** (motion-corrected with the background
  floor removed, the default), **Max so far** and **Residual**. Max so far is the
  brightest each pixel has been in Bg removed since the run started, so every cell that
  has fired stays lit: with the footprints drawn over it, light that no footprint covers
  is activity no cell has claimed yet. It is built from the frames shown (one per batch,
  two averaged), skips frames that motion correction flagged (held frames are kept), and is a display only: the
  export's `fov_max` is built from every frame. The residual is the background-removed
  frame minus every footprint times its trace: light that no cell explains yet. It is
  computed only while you look at it, from the next batch of a running pass once the
  model has cells.
- **Display range** (toolbar, right): each view has its own fixed range, drawn as a
  grey colour bar between its two end values. It is fitted once from the first frames
  and then held: changes in brightness stay visible. Type an end value to change it,
  or press the re-fit icon (four corners) to fit once more from the most recent
  frames. Nothing else changes it.
- **Overlay legend** (a chip in the image's top left: the colour mode's marks and
  name). Click it to open the card: **Off**, **Contours** (the outline at 35% of each
  cell's peak, the default over a frame), **Footprints** (the default over Max so far: each footprint over its full extent,
  opacity = value over its own peak, no threshold; with Live activity, lit by the light
  its cell adds, so a quiet cell is not drawn) or **Both**. **Colour by** picks
  the colouring (when found, slow-loop status, QC pass/fail, peak SNR, trace fidelity,
  crosstalk, footprint error). The legend shows the scale, which is fixed per mode.
  Under **Display**: **Live activity** lights each footprint up by the light its cell
  adds to the image while the run plays: each pixel by the cell's largest trace value
  since the last update times the footprint's value there, on the fixed display range of
  the **Bg removed** view, whatever view is shown (so a flash looks the same in every view,
  a dim cell looks dim, a bright one bright, and a cell whose transients shrink gets dimmer;
  Refit or a typed range on Bg removed changes it). It then fades and updates twice a second. Until you pick a colouring
  yourself, Live activity is the colouring while Discover runs (over Max so far: when found, since Live activity would hide the quiet cells) and QC pass/fail otherwise;
  your pick is remembered in this browser. **Rainbow by ID**,
  **Neon** (glowing outlines) and **Candy** give every cell its own colour; these three
  are hidden while Fun touches are off. They change only the overlay colours.
  A cell that left the library (deleted, or merged into another) keeps a dotted orange
  outline for 300 frames, and the legend counts the run's removed and merged cells.
  Over the motion-corrected views (Motion-corrected, Bg removed, Max so far, and a saved
  result's Mean and Max) a thin white line bounds the region **always in view**: the pixels
  that held data in every frame so far after motion correction. cala reads only these;
  outside the line the frame is 0, so no cell is found there and footprints stop at the line.
  The region only shrinks, mostly early in a run, and a Joint run's is the part every session
  shares. The export holds it as `keep_mask`.
  **Residual heat map** lays the per-block residual (noise units, log scale) over the
  image. Click the chip again to fold the card. On a narrow image (a phone-wide
  window) the card starts folded so it does not cover the cells.
- **Onsets** (the strip under the field of view): the population's activity over the last
  minute of recording, one column per half second. A column's height is the share of the
  cells read there whose trace rose 8 noise sigmas over its baseline in that half second, on
  a fixed scale of 0 to 25% of cells; a column of 15% or more is drawn warm (many cells at
  once: a real burst, or often motion). Columns are placed by recording time and read from
  solved traces only, so the speed of the run changes little; an empty column was not read. The line above it says what the
  last two seconds show. **Show on cells** switches the colouring to Live activity.
- **Zoom and pan**: scroll to zoom around the pointer, or use **-**, **+**, **Fit** and
  **1:1** (one recording pixel per screen pixel). Drag to pan. While zoomed, a minimap
  in the top right shows where you are; click it to jump. Click a cell to select it.
- **Scale bar**: a bar of a round length (for example 100 µm) over the image, above the zoom
  bar, in every view (video, footprints, contours); it spans about 10 to 20% of the width in
  view and follows the zoom. The µm per pixel comes from the **Microscope** settings (a preset,
  the microscope the recording names, or your own optics); when none of them gives it, the
  Miniscope V4 is assumed and the bar says so ("100 µm (assumed V4)"). Only a footprint set in
  pixels without optics leaves the bar in pixels, saying "µm per pixel not set". It is drawn over the image and does not change it.

**Start page.** Open a recording or drop a folder onto **Recording**. For a live
source, enter its WebSocket URL and choose **Set up stream**. The illustration links
each cell to its trace when you point at it with Fun touches on.

**Setup page.** Opening a folder (one recording or an animal's sessions) or connecting
to a live stream does not start a run. It shows the **setup page**, from top to bottom:

- **The data**: the first frame of the recording (raw, on the full range of its bit depth,
  with a scale bar and a ring the size of the footprint), and the sessions, frames, recording
  length, frame rate, field of view and microscope. Each fact says where it comes from: a
  frame rate that is not in the files is marked until you set the override, and a
  microscope the recording does not name reads "assumed" (a Miniscope V4). The scale bar
  is in pixels only when the footprint is set in pixels and no optics are set.
- **Results** lists the loaded datasets and where runs will be saved. For several sessions,
  use the first-frame thumbnails to identify recordings, then add steps to the **Run plan**
  below the table. Each row shows its step numbers. Adding a step does not start it.
  Once results are available, **View results** opens the current run and **History** lists earlier runs.
- **Run settings** groups each choice with its stage. **Discover** sets look-back, new
  cells and starting footprints. **Final settle** shows the fraction of the pass selected.
  **Extract** is optional for recordings. A live stream with factors finishes both stages
  after its last frame. The sticky bar shows the stages that will run.
- **Microscope and cell size** leads with the one number it decides, the footprint in pixels,
  as a chain: **[microscope · µm per pixel] × [cell µm × spread] → footprint px**, with the
  footprint on its fixed 4 to 64 px gauge under it. Below are the microscope picker and the
  **Cell body diameter**; **Fine-tune** (folded) holds the footprint spread and **Custom
  optics** (folded) the microscope's sensor and lens values.
  **Advanced** holds **Process at half resolution (2 × 2)**, detection and merging details,
  plus Speed and Repeatable for recordings. The camera paces a live stream.
- **The run bar**, which stays at the bottom of the window however far the page is scrolled:
  what will run (sessions, frames, recording length, the stages in order, the speed, the
  footprint) and **Run** (one session) or **Run plan** (several). When the run cannot start,
  the button is greyed and the reason is written beside it: the sessions are still being read,
  the plan is empty or has an error, the footprint is outside 4 to 64 px on the frames of a
  session in the run, or a field holds text that is not a valid value. **Show** scrolls to the
  field to change.

**Run** opens the run page, which starts at once. With look-back enabled at a nonzero
rate, Discover shows the cumulative frames re-read and a sparkline of recent re-reads
per second (0–500).

The **Microscope and cell size** card shows the **footprint** the run will use as a chain of
chips: the microscope with its µm per pixel, times the cell body (µm) and the footprint spread,
gives the footprint in pixels (and µm at the sample); with **Process at half resolution** on,
one more link shows the footprint after 2 × 2. Each chip goes to its setting. The gauge under the
chain places the footprint on its fixed 4 to 64 px range; out of range, the gauge and the
footprint turn red, the run is held, and the chip that caused it is marked (the cell, the
microscope, the half-resolution step, or a footprint set in pixels). A footprint set in pixels
(Advanced) shows as **set in pixels** in place of the cell. The **Processing stages** card shows
the stages that will run, in order. The settings are grouped:

- **Microscope** (the picker beside the cell body): **Miniscope V4**, **Miniscope V3** or **Miniscope Zero** fills the
  optics, the cell body diameter and the point-spread σ (each can be changed, the optics after
  **Edit optics**; the field shows
  **preset**). With none
  picked, the recording picks it when it names its microscope: a Miniscope DAQ `metaData.json`
  whose `deviceType` (or `deviceName`) names a Miniscope V4 or V3 (`Miniscope_V4_BNO`,
  `Miniscope_V3`) or its sensor (Python480, MT9V032), or a live source whose hello does. The
  page then says **Detected Miniscope V4 from the recording (deviceType "Miniscope_V4_BNO" in
  metaData.json)** (a **detected** badge on the picker and the microscope chip; hover it for
  the evidence), the fields show **detected**, and the run file records `detected:<id>`. A
  detection is never saved into a config file or the project defaults, and any optics value
  you, a file or the project set replaces it whole. When nothing names the microscope, the picker
  reads **Not identified** with an amber **assumed V4** badge, and the page
  sizes the footprint at the V4's 1.6 µm per pixel (binning 1, whatever the frame width). The V4
  is a Python480 sensor (4.8 µm pixels, 608 px wide) at 3×: 1.6 µm per pixel, or 3.2 µm when
  its frames are 2 × 2 subsampled to 304 px (the binning follows the frame width when it is a
  whole fraction of the sensor's, within 3 %; any other width is taken as a crop, binning 1).
  With no microscope set, a frame that is a whole fraction of the V4's 608 px, or wider than
  it, gets an amber **check frame** badge and a warning on the Field of view tile: the assumed scale is
  probably wrong, pick the microscope. The V3 is an
  MT9V032 (6 µm pixels, 752 px wide) at about 6×: 1.0 µm per pixel. The Miniscope Zero (wireless)
  is the same Python480 sensor (4.8 µm pixels, 808 × 608 px) at a measured 1.6×: 3.0 µm per
  pixel in **crop mode**, a 200 × 200 px ROI read without subsampling (about 600 µm across, cells
  of about 5 px). The preset sets **Sensor binning** to 1 whatever the frame width: a 200 px
  frame is no fraction of the 808 px sensor that tells a crop from a 2 × 2 subsampled read-out
  (both are 200 px wide), so the preset says which. A Zero recording saved 2 × 2 subsampled
  (set **Sensor binning** to 2: 6.0 µm per pixel, cells under 3 px) is refused with the cause
  named, and so is **Process at half resolution (2 × 2)** on a crop-mode recording. A Zero recording is not
  detected from its files (the public ones carry no `metaData.json`): pick the preset by hand.
  The run file records the
  preset as the source of those values (`preset:miniscope-v4`). Presets are files in
  `crates/cala/presets/`; another microscope is one more file.
- **Process at half resolution (2 × 2)** (spatial binning, under **Advanced**; off by default;
  not the microscope's **Sensor binning**). On, it averages each
  2 × 2 block of pixels as the frames are read, before any processing, so every stage works on a
  quarter of the pixels: roughly 2–2.5× faster and much lighter on memory, for a small loss on
  small or dim cells. Sizes in µm keep their meaning and halve in pixels (the footprint chain
  ends with the footprint after 2 × 2). Footprints, traces and the export are on the
  binned grid; the export says so (`spatial_binning`, with the recording's own size). 2 × 2 is
  offered only when the binned footprint stays at least 4 px wide and the point-spread σ at
  least 0.6 px (it was measured down to 5 px footprints, a Miniscope V4 at full frame); greyed,
  its tooltip says why. A recording already reduced 2 × 2 at acquisition (304 px from a
  Miniscope V4 with the microscope picked) has no room for it. A detected microscope reads any
  frame at sensor binning 1, so a 304 px V4 recording counts as a crop at 1.6 µm per pixel; the
  microscope then gets an amber **binned or cropped?** badge (hover it for the detail). If it was binned or
  subsampled at acquisition, set **Sensor binning** to 2. Every session of a run uses the
  same binning, and a run started from the footprints of a past run needs the same frame size
  and binning.
- **Cell body diameter** in µm at the sample (default 10 µm), what you would measure, and
  under **Fine-tune**, **Footprint spread**, how much larger a cell's footprint looks than its
  body (mostly scattering: deeper or blurrier imaging spreads more; the fold's title shows its
  value). The engine works on the footprint, and the chain shows it live ("footprint 10 px ·
  16 µm" at the defaults). The defaults are physical: 10 µm bodies and a spread of 1.6, so a Miniscope V4
  (1.6 µm per pixel) gives a 10 px footprint and a V3 (1.0 µm per pixel) 16 px. When unsure, err large: a footprint set too small loses far more cells than one too large.
- **Custom optics** (folded under the picker; its title shows the values): **Sensor pixel
  size** (µm), **Magnification**, **Sensor binning** (binning at acquisition, not **Process at
  half resolution**) and **Sensor width** (px). While a preset or a detected microscope gives
  them they are shown read-only; **Edit optics** makes them editable, and a value you change
  then sits over the preset's (its badge reads **set**, the microscope's **edited**). One frame pixel is sensor pixel size × binning ÷ magnification at the
  sample; with the sensor width and no binning given, the binning is the sensor width over
  the frame width when that is within 3 % of a whole number of at least 2, else 1 (a crop), and
  the microscope's badge says which it took. These optics are used once the sensor pixel size and the magnification are
  both set (else the assumed Miniscope V4's are, and the badge says so); a footprint out of range (4–64 px) holds the run and the card
  says why.
- **Look-back**: how much Discover re-reads for each new cell. **Off** (the default for
  recordings) re-reads nothing during Discover, so a footprint is built only from the frames
  after its cell's birth until the Final settle, which still runs and gives the same final
  results as the other levels; nothing else changes. **Standard** (the default for live
  streams) re-reads one past frame per new frame for the new cell and its neighbours: sharper
  footprints and cleaner separation of neighbours before the stream ends, for about 10 % more
  Discover time. **Light** re-reads half as much and **Thorough** twice as much, at about half
  and twice Standard's extra Discover time; their final results equal Standard's, and the
  footprints during Discover are slightly less or slightly more sharp. Hover a level for its
  description; the line under it describes the one picked. A level you pick, or one a config
  file, the project or the session sets (`lookback.rate`), wins over the default; Save config
  writes the level only when one is set this way. A config file that sets another
  `lookback.rate` runs at that rate (shown as Custom); one with `lookback.enabled` off runs as
  **Off**, a live stream too. `?lookback=0` holds the level at **Off** for every start (for
  measurements) and locks the setting; the Final settle still runs.
- **Final settle** (Thorough, Standard, Quick), and under **Stages**,
  **Find new cells** (on by default; off, Discover keeps tracking the cells it has but finds
  no new ones, so a run started with it off and without a seed ends with no cells; this one applies at once, also during a run) and **Extract after Discover**
  (on by default; off, the run is **Discover only**: it writes the footprints with the traces
  Discover solved as it read, and skips Extract, for when you only want the footprints).
- **Advanced** (folded): **Footprint diameter in pixels** set directly (it then overrides the
  cell body, the spread and the optics, and the run record says so), **Point-spread σ** (µm at
  the sample: the blur of the imaging, optics, scattering and defocus together; light is smoothed
  at it before a footprint's outline is traced. The V4 preset gives 2.4 µm, 1.5 px at full frame;
  the V3 preset 2.5 µm, an estimate from its optics. With no preset it is the V4's 2.4 µm through
  your optics. A value you set overrides the preset; the run record states the σ used and whether
  it came from the preset, an override or the V4's value scaled), motion correction (largest shift, in µm at
  the sample: 24 µm, 15 px on a V4; the template time constant; **Chance-peak probability**,
  default 1e-6: a frame whose correlation peak noise alone could often reach keeps the previous
  frame's shift and is counted as **held**), preprocessing, the cell finder's thresholds and memory, the look-back
  horizon and the QC pass rule. Each field's **?** explains it and gives its range; a value
  outside the range is refused with a message under the field.
- **Start from footprints of a past run** (in the **Processing stages** card): pick a result of the project or an export file,
  which cells (**All**, **Pass QC** or **Listed ids**) and what the run does with them:
  **Refine + find new** (Discover starts with those cells, refines them and finds new ones,
  which get ids above theirs) or **Apply unchanged** (the cells are traced through the
  recording as they are, with their ids, then Extract). The cells are aligned to the new
  session first; cells that leave the frame are dropped and counted, and the run page shows
  the source, the cells kept and the shift.
- **Repeatable runs** (under **Speed**; off by default): **Repeatable** on makes two runs of
  the same recording with the same settings at a target speed give identical results. The
  run applies its results at fixed points in the frames and waits there for a late one, so
  the Final settle can be noticeably slower on long recordings (about +40 % on a 10-file
  30 fps recording). It has no effect at **Max** or on a live stream (the field is greyed
  out for a stream). It is saved and loaded with config files and project defaults, and the
  run file records it with where it came from (`config.sources`). If a repeatable run could
  not keep its guarantee (it was at Max for a while, the fast loop dropped a batch, the
  flat-field estimator stopped answering), the run record says so in
  `settings.repeatable_result` with the cause and the frame. A second run of the same
  recording starts from the flat-field map the first one stored, so it can still differ from
  the first.

A setting that is not its default shows where it came from (**set** here, **file**,
**preset**, or **project**, **step** or **stream** for a value the project gives: see below) and a ↺ to
return it to its default. Settings set elsewhere in the app (the flat field, the QC
pass/fail export filter) are not repeated on the setup page.

**Settings on the run page.** The run page has no settings to edit: the **Settings** tab
lists each value the run asked for and where it came from (set on the setup page, a file,
the project, the step or the session). Only **Find new cells** can change there, as it
applies at once. **Restart** (↻ on the rail) runs again with the same settings; **Change
settings and run again** (in the Settings tab), **Back to setup** and the **Cala** title in the
header go back to the setup page with the settings as they were (a running run stops). From the
start of a run until its result is exported or written into the project, and while an export is
being written, these, **Open another folder**, **Back to CaLab** (the CaLab landing page, at the
right of every header) and closing or reloading the tab ask first. A
saved result opened with **View results** has **Run again with these settings**: the setup
page with that run's settings loaded, as **Load config…** would.

**Config files.** **Save config…** writes the values you set (not the defaults) and where
each came from to `cala-config.json`; **Load config…** reads one back, for another
recording or another animal. A config file is JSON, may carry `//` comments, and may list
only some settings: the rest keep their defaults. Load refuses a file with a value outside
a setting's range and names it; a key that is not a setting is listed (with the setting it
probably meant) and kept in the file, but not used. The **Speed** block is part of the
settings: a file that sets any of its fields sets the block (the fields it leaves out take
their defaults). A setting the app does not apply (the visit worker count, the crop region,
non-rigid motion) is named under the buttons as not used, and the run uses its default. **Clear** returns every setting, the Speed block included, to its
default. An example is in `apps/cala/docs/example-config.json`; every setting, its unit and
its range are in `crates/cala/schema/cala-params.schema.json`. The export's run record
holds what was asked for, where each value came from, and the footprint diameter in pixels
the run used. Config files of the older layout (params version 1, an **Expected cell
diameter** in µm) still load: that diameter becomes the cell body with a spread of 1, so it
gives the same pixels.

**Load config…** also takes a run's `calab-run.json` or a past export (`.npz`): it loads
what that run **asked for** and the speed it ran at, not what its data set, so the new run
reads its frame rate and microscope from its own recording. **Also pin what the data set**
loads the microscope that run's recording named too, as settings. The frame rate is never
pinned: it belongs to the recording, and a run always reads its own. **Config (.json)** in the Export
menu saves a run's settings as a config file.

**Project defaults.** **Save as project defaults** moves the values you set (and a loaded
file's) into the project: every run of the project starts from them, in this and later
visits. Tick **This session only** first to save them for this session alone (**Save for
this session**). A run's settings are, from lowest to highest: the defaults, the project's
defaults, the plan step's settings, the session's own, a loaded config file, then what you
set on the setup page (a microscope preset sits between the session's own values and a loaded
file; picking one replaces a file's or your values of the same fields). With several sessions the setup page starts from the project's
defaults; a session with values of its own is marked **(own settings)** in the table, and a
value you set on the page wins over them in every run. They are kept in `calab-project.json` (`defaults`, each stream's
`overrides`, each step's `params`; it can be edited by hand) and the run file names the
layer each value came from.

**Run tab.** The tab that opens with the run: the stages first, then the run over the
recording. A problem (the run's error, cell discovery's, the frame-memory warning) is a
card at the top of the tab; the rail's alert line names it too.

- **Progress**: one row per step, **Discover**, **Final settle** and **Extract**. The
  running step is a panel with its header (name, state, percent), its bar and its meter
  rows, each on a fixed range (the rail has its speed and time left):
  - Discover: **Visit rate** first (visits per frame on a fixed 0 to 0.5 scale, the target
    tick and its allowed band, 2/3 to 4/3 of the target, shaded; amber with ⚠ and a note
    while the run is held slower than your Speed setting to keep it up), then, with
    look-back, **Cells waiting for data** (of the cells found) and **Look-back re-read**
    (frames), and **Lag behind reading**: how many frames the cell
    model is behind the frames read (fixed 0 to 60 s of recording).
  - Final settle: **Cells still moving** (the tick marks where the footprints count as
    settled), **Footprints settled** and **Visits per frame** (0 to 1; on factors, where
    the settle goes window by window, **Refining visits per window**), with a note when it
    reads the factors or re-reads the file (and why). **Stop Final settle** is on the rail.
  - Extract: its frames-per-second trace and **Traces** (the number of cells it solves).

  Every other step is one line: a finished step is its stage colour with ✓ and its result
  and time ("✓ Discover · 383 cells · 0:48"), a waiting one says waiting, one that will
  not run says off and why (a live stream with `?factors=0` shows Discover only).
  Extract's line carries its button, **Extract** (or **Extract
  again** once it has run), and under it Extract's status ("Extract done …", or what it
  waits for) and, when they apply, a hint about the next step.

- **Over the recording** (**Over the stream** for a live run): one strip with three rows on
  the same time axis, so a moment lines up in all of them, and one set of time labels under
  the last row (stream time, m:ss). The **Plot window** control (**Whole run** and, when the
  run is long enough, **24 h**, **1 h**, **10 min**, **1 min**) and the whole-run strip
  above it set the window for all three rows. Click the convergence plot to inspect a time
  (the other rows mark it; its time shows as a violet chip in the strip's header, and ✕ or
  Esc clears it), or drag on it or on the whole-run strip to brush one.
  - The convergence plot: the overlaid metrics (cells at frame, new cells per minute,
    churn, stable, explained, residual). **Cells at frame** is the count at each QC
    snapshot (once per second of recording); it stops at the end of Discover, so
    afterwards the rail's **Cells** is the current count.
  - **fps** on a fixed 10 to 500 log scale: the target dashed (Max at the top), the speed
    achieved solid, the floor dotted, and in Curve mode the plan in long dashes; a thin
    line marks each change of target.
  - **Workers busy, by kind**, 0 to the number of workers: each reading (about once a
    second) covers the time since the reading before it, so the bands are steps; the
    interval since the last reading is drawn up to the playhead and settles when its
    reading comes in. The colours are the worker squares' (see the Compute tab).

  A recording with look-back adds a **Final settle** column on the right, on its own axis
  (the frames it re-read, 0 to its plan), because no recording time passes then: its
  frames per second (fixed 10 to 500, log) and its work by kind. The strip redraws at most
  twice a second.

- **Sessions**, with where the run's results go. In a run of several sessions it holds the
  mode, the run's status, a meter of the results written (and, for a project's plan, of its
  groups), and one row per session with its state (written ✓, running, pending, skipped,
  failed) and, in a Joint run, each boundary's health badge. A session is written only once
  its file is on disk; when the project's files cannot be updated after a run file is
  written, a red card under the status says so (the run goes on).
- **Share data** (a recording opened from files, when the app is connected to the
  CaLab community backend): see [Sharing a recording](#sharing-a-recording).

**Export** is on the rail, in the place of the run's buttons, once there is a result
(Extract done, or a live run ended).

**Cell tab.** From top to bottom:

- The selected cell's **footprint** over its full extent (its own peak = 1, no
  threshold), on a **linear** or **log** scale (the log scale spans the 2.4 decades the
  stored 8-bit footprint holds). The white line is its support and the grey lines are
  its neighbours' outlines. The slider steps through the footprint's versions. Next to
  it: the QC verdict (one status mark and a short label, with the reasons), where the
  cell sits, and the frame at which it was found.
- Its **QC metrics as bullet bars**, each on a fixed range; where a rule has a
  threshold, a tick marks it: peak SNR (log scale 1 to 100, tick at the pass level 5),
  neighbour r (tick at 0.8, the pair level), motion R² (tick at 0.2, the motion flag),
  then trace fidelity, crosstalk (vif) and max overlap (no threshold). Footprint error
  and events per minute have no absolute scale, so they are figures only. A grey dash
  means not measured yet.
- The **Trace** / **Demixing** switch picks the view below: **Trace** shows the whole
  session as an overview with a live detail window that takes the rest of the tab's
  height. The frames before the cell was found are shaded grey on both. **Demixing**
  shows the overlapping neighbours.

The arrows step through the cells by id. With no cell selected, the tab lists the
cells with the highest peak SNR, each with its status mark and SNR bar; click one to
select it.

**QC and History.** **QC** is the cell table (see
[Reading the quality-control indicators](#reading-the-quality-control-indicators)); click
a row to select the cell; its sort, filter and columns stay while you look at other tabs.
**History** is described [below](#the-history-view-how-the-run-evolves).

**Compute tab.** Where the run's machine time goes, in four sections:

- **Speed** (also on the setup page): **Max**, **Fixed**, **Curve** or **Auto**. Max and
  Fixed show the track, fixed 10 to 500 fps on a log scale: the hatched start is where
  going slower gains nothing, the **floor** tick is the slowest useful speed, the **max**
  tick what this machine reaches now (a target above it behaves as Max), and a light fill
  shows the speed achieved. The labels over the track never overlap: when they would, the
  max label wins. Drag the thumb, or use the arrow keys, to set a Fixed target; at Max the
  thumb sits on the **Max** stop. **Curve** shows its plan instead of the track: the target
  over the recording (0 to 100 %, same fps scale, the floor dotted, a line where Discover is
  now). **Auto** shows its time budget: before the run, a bar of a Max run's time plus the
  extra time you allow; during the run, **Budget used** in seconds of the budget (paused
  time does not count). When the run is held slower than this setting to keep Discover's
  visit rate up, a line here says why. The setup page also shows the **Visit rate** gauge;
  on the run page it is the first row of Discover's panel in the Run tab.
- **Workers**, with how many run on your CPU threads (e.g. `11 on your 10 CPU threads`:
  there can be more workers than threads; the system shares the threads out, and many
  workers wait for work most of the time): one 28 px square per worker (a browser thread),
  grouped as Frame loop, Cell model, Footprint helpers, Look-back and settle, and, when the
  run compresses its frames, **Compress** (the compress worker and its helpers; their time
  waiting on the GPU does not count). Each square fills from the bottom with one colour per job (**Read frames** light
  blue and **Find cells** blue, the Discover colour; **Look-back** teal; **Background
  settle** plum stripes and **Final settle** plum, the Final settle colour; **Compress**
  olive; grey is **Idle**), each as tall as that job's share of the last
  second; the figure under the square is how busy the worker was, in percent. The **?**
  beside Workers explains the squares; hover a square for the split. Read frames, Find
  cells and Look-back are the jobs of Discover; while the Final settle
  runs, all the work of the Discover workers is Final settle. Compress is in
  the squares and the rail's CPU figure only; the History and the time strip plot
  Discover's jobs. Extract runs after it and is not in the grid. A browser cannot read the
  whole machine's CPU load or the GPU's utilisation, so these are cala's own workers only.
- **Background jobs**, when the run has them: **Compress** (windows, workers, fps, windows
  waiting, and the factor files' size). Hover the row for the detail (mean rank, time per
  frame). A stopped job says why.
- **Time per frame** (folded; open it to see): where the time per frame goes, as rows on
  one fixed log axis in ms (0.01 to 1,000): the pipeline stages (one dot each, the mean per
  frame), then the fast loop, online QC and slow loop over recent batches, each a bar from
  the mean to the max with a dot at the 99th percentile and the figures mean · p99 · max
  beside it. The dashed line on per-frame rows is the frame budget, the time one frame
  lasts at the recording's frame rate: a stage to its right is slower than real time. A
  series with no samples is a grey dash. Under them are the slow loop's counts (working
  set, adds, merges, refines, rejects, library versions, reservoir size) and a meter of the
  frames it dropped. It refreshes at most twice a second.

**Settings tab.** What the run was asked to do, from top to bottom:

- **Settings used**: the settings the run started with (for example "Look-back Off ·
  Final settle Thorough · Extract after Discover"), and each further value the run asked for
  ("Cell body diameter 12 µm") with its source. **Find new cells** can change here (it
  applies at once), and **Change settings and run again** goes back to the setup page with
  these settings.
- For a run seeded from a past run's footprints (**Seeded**, or **Apply**), the seed line:
  the source, a bar of the cells kept of those offered, and the shift that placed them
  (or **not aligned**, **alignment failed**).
- **Recording**: the recording's facts (**Frame size**, **Frames**, **Frame rate** with its
  source, **AVI header rate**, **Row order**, **Files**),
  with any warning about them, such as a missing frame rate, as an amber line with a ⚠
  above them (the rail's alert line shows it too).

**More ▾.** The diagnostics: **Correlation** (below), **Flat field** (the sensor gain map;
see [The flat field](#the-flat-field)) and **Raw file** (scrub the recording as read from
disk; not for a live stream). A saved result opened with **View results** has no Compute or
Settings tab; its recording's facts are under More, as **Recording**.

**Correlation tab.** A check for incomplete demixing of neighbouring cells. Until you
press **Compute** the tab shows the plot's empty axes. Press **Compute** (once, on
demand; it never runs with the pipeline, and **Recompute** repeats it): for every pair of cells it takes the Pearson correlation of their traces
(each minus a 15 s moving average) and plots the median per bin of centre distance,
in soma diameters D (the median equivalent diameter of the footprints at half
maximum), with the interquartile range as bars, over a faint scatter of the individual
pairs (r against the exact distance, 0 to 6 D). Every pair within 6 D is used and drawn
(thinned uniformly at random only on very large fields, and the note says so); points
above or below the plot are not drawn and are counted under it. Cells that share no signal sit near 0;
excess correlation at close range means light is shared between neighbours' traces.
The dotted line is the median r of far pairs (1.5-3 D apart), the level expected with
no leak. The y axis is fixed at -0.1 to 0.5 and widens (in 0.1 steps) only when a bar
falls outside it. After Extract the traces cover the whole recording; before that they
cover the frames each cell has been tracked.

## The History view: how the run evolves

Every quantity the run tracks is kept over the whole run, from a 5-minute file to a
5-day live stream, and drawn on one time axis (elapsed stream time: `m:ss`, then
`h:mm`, then days `d0`…`d5`).

- **Groups.** The Run tab shows **Convergence**. The **History** tab shows one group
  at a time: **Scales** (cell diameter, PSF and flatten σ, once the scale estimator
  lands), **Imaging** (noise σ and background, both the median over the field of
  view; flicker gain and offset; flat-field updates as stems), **Motion** (dy, dx,
  share of frames flagged, share of frames held, registration quality; a held frame kept
  the previous shift because it had no reliable motion signal, which is not a fault: a recording
  without motion holds most of its frames) and **Throughput** (processing rate,
  slow-loop lag, and for a live stream frames dropped per minute and live lag).
- **One plot per group.** Every series is drawn against its own fixed range, so they
  share one plot. The chips above it are the legend and the readout: click a chip (or
  a line, or use the arrow keys) to select a series. The selected one is drawn in
  full with its min/max envelope, and the y axis shows its units and range; the
  others are dimmed. Hover a chip for its full name, range and unit.
- **Hover** shows every series' value at that time, with the clock time. **Click**
  pins the time: the chips show the values then, in violet, and the Run tab's
  **Over the recording** header shows it as a violet chip; **Esc** or the chip's ✕
  returns to now.
- **Zoom.** Drag on the whole-run strip, or drag or scroll inside a plot, to choose a
  window; double-click returns to the whole run. The window and the pinned time are
  shared by every plot.
- **Fixed ranges.** Ranges come from physics and biology, never from the data, and
  they never shrink. When a value goes past one, it steps up once along 1, 2, 5 x 10ⁿ
  (or doubles): the old limit stays as an amber dashed line, a ⇡ marks the step, the
  event goes into the log, and the group tab gets an amber dot.
- **Events.** The lane above each plot marks flat-field maps, pauses, gaps and
  warnings, and range steps; the **?** button explains the icons.
- **Expand.** The ⤢ button swaps History into the large area, with every group at once;
  the field of view moves into the History tab and stays live (selecting a cell there
  keeps you on the History tab). ⤡ restores it.
- **Old periods are coarser.** The newest hour is kept at 1 s resolution, older
  periods at 4 s, 16 s, 64 s and 256 s bins; each bin keeps its minimum and maximum,
  so a spike is never lost. About 9 MB covers 5 days. The per-frame motion and
  flicker are in the export at full resolution regardless.

## How a run works

A run has two named stages: **Discover** and **Extract** (see
[docs/stages.md](docs/stages.md)).

1. **Run starts Discover.** Opening a recording shows its setup page; pick the settings and
   press **Run**. The run page opens and the recording is walked in batches. Preprocessing and
   motion correction run in workers, so the page stays responsive. The field of view
   shows the frame being processed at the stage you pick, with the cells over it.
2. **Discover finds cells.** A slow loop looks for new cells and prunes bad ones
   while the fast loop extracts traces with the library as it stands. The traces
   emitted early were solved with the cells known at that moment. **End Discover**
   (■) ends it at the frames read so far.
   How many cells Discover finds depends on how often it revisits each part of the
   field of view (its **visit rate**), so Discover keeps that rate fixed, not tied to how
   fast the machine is: 0.15 visits per frame. (An experimental **Auto** schedule,
   opt in with `?debug&visitrate=auto`, instead keeps 0.15 while new cells keep turning up,
   slides down to about 0.04 as they stop, and goes back up if new cells appear later.
   Once the field is mapped it saves visits (about half on a
   30,000-frame recording), but Discover is only a little faster for it (3–8 % at Max in our tests on long
   recordings, little on short ones), and it finds a few fewer cells: the late,
   rarely active cells that extra visits still pick up (1–2 % of matched cells on
   simulations, about 5 % of cells on real data), so it is not the default.) The **Visit rate**
   row of Discover's panel (Run tab; a gauge in Speed on the setup page) shows the visits
   per frame achieved (0 to 0.5), the target in force ticked and the allowed band shaded;
   its tooltip says which schedule runs.
   Within the rate, a run never makes more than 4/3 and, on a recording, never fewer
   than 2/3 of its visits per frame: on a fast Speed setting or at **Max**, when the
   workers cannot keep up, the run is held slower than asked: the visit rate and the
   rail's Speed turn amber with ⚠, and the Speed control (Compute tab) says "Held at N fps
   to keep refinement up"; a slow or paced run no
   longer over-visits. The same recording then gives about the same cells at any speed
   and on any machine. A live stream cannot slow down, so it keeps only the upper limit.
3. **The Final settle ends Discover.** At a **Look-back** level above Off (a live
   stream's default, Standard), Discover also re-reads earlier frames for each new cell,
   so footprints converge as it goes. After the last frame it runs a **Final settle** (Thorough by default; pick Quick,
   Standard or Thorough under **Final settle**) before it publishes the final library.
   The stage track shows **Final settle** while that runs, and **Stop Final settle** on
   the rail keeps what was refined so far. A live stream has no file to re-read: its
   look-back reads the factors it compresses while it streams (the window still open from
   the compressor's frames) and runs behind the stream like the rest of the cell model,
   so frames are never held for it. If those factors are given up, look-back stops for the
   rest of the stream and the Run tab says why; with `?factors=0` a stream has no
   look-back. **Off** under **Look-back**, a recording's default, stops Discover's look-back
   reads (the Final settle still runs; `?lookback=0` holds Off). There is no separate Refine stage any more: look-back and the Final
   settle replaced it.
4. **Extract extracts traces.** It replays the recording with the final library, using
   the motion and flicker recorded during Discover, so a cell found late has a trace from
   frame 0. Run it with **Extract** once the footprints have settled. It starts by itself when Discover (and its Final settle) ends while **Extract after Discover** is on (the default). Turn it off for a **Discover only** run: the export then holds the footprints and the traces Discover solved as it read (frames before a cell was found, and early frames of a long run that the trace memory did not keep, are NaN; no signed traces), and the run file lists Extract as skipped.
5. **Export.** Once Extract has finished, the **Export** button on the run rail opens a menu with **Export (.npz)**, which writes the main file: traces (cells x frames), cell
   ids and centroids, sparse footprints, per-frame motion and flicker, per-cell QC,
   and a JSON block with the run's provenance and the stages that ran. It holds two
   trace matrices: `traces`, which never goes below 0 (a quiet cell sits at exactly 0),
   and `traces_signed`, the same traces without that clip, so a quiet cell's noise
   is centred on 0 and can go negative. **Export for CaDecon (N cells)** writes just
   the signed traces of the cells that pass QC (untick **QC-passing cells only** to include
   every cell), for CaDecon, which needs the zero baseline. On live traces (a live stream or a
   Discover-only run) it reads **(k of N cells usable)**: CaDecon skips a cell with gaps,
   and Extract gives complete traces. Both wait ("QC finishing…") for
   Extract's QC of the whole recording, which follows Extract by a moment; if that QC
   fails, the run rail says so and the export carries the provisional live QC. The
   `.npz` names its QC in `meta_json.qc_basis` (`extract`, `discover` for a run with no
   Extract, or `provisional`). Python:
   `np.load("<folder>_cala.npz")["traces"]` (or `["traces_signed"]`). A live run has no
   Extract and no signed traces. The `.npz` also holds a mean and a max
   image of the field of view (`fov_mean`, `fov_max`), the flat-field gain map
   (`flat_field_gain`, when one was applied), the run's history
   (`history_L0` … `history_L4`) and event log (`run_events_json`); see
   [Reading the run history in Python](#reading-the-run-history-in-python).

## Projects: one recording, an animal's sessions, a live stream

Everything Cala opens is a **project**, and every run writes its results the same way,
into the project's `calab-project/` folder next to the data (raw data folders are only
read). What you open decides how big the project is:

- **One recording folder** is a project with one session. It opens on its setup page (its
  one session, the settings and **Run**); **Run** asks (in Chrome and Edge) for permission
  to save into the folder, then runs Discover, Extract and writes the results. **Back to
  setup** in the header returns to it; **Restart** (↻) after a run ended starts a new run.
- **An animal folder** (for a Miniscope V4 tree, the folder that holds
  `date/time/My_V4_Miniscope/`) is a project with one session per recording folder, at
  any depth; behaviour cameras are left out (see above). It opens on the same setup page,
  with its session table and the run plan.
- **A live stream** (the live-source field) is a project with one session and no folder:
  connecting opens its setup page, **Run** connects and runs, and its results download as a
  zip when it ends. With `?live=<url>` in the address the stream connects and runs at once.

The project's table:

- **If the folder holds several animals** (an experiment folder with one subfolder per
  animal, each with several sessions), the app offers to open one animal at a time.
  Pick the animal, or open everything as one project.
- **The session table** lists each session: its folder, date and time (from
  `metaData.json`), length, then whether **Discover** and
  **Extract** ran, the **Cell IDs** column, and the **current result**. Rows marked with
  the same letter in **Cell IDs** (and the same coloured edge) share cell ids: they come
  from one Joint run, so cell 7 is the same neuron in each. `own` means a session's ids
  are its own (a Separate run). **History** on a row lists every result of that session
  with its run, date, cell count and file path.
- **Run plan.** Tick sessions, then **Add joint run** (one Joint run through them: one
  library, shared cell ids; Discover runs through all sessions in order, look-back re-reads
  frames of the session it is in, the Final settle at the end covers every session, and
  Extract solves each session with the final library) or **Add separate runs** (each
  its own run). Sessions of a Joint run must have the same size and bit depth. Repeat to
  build a plan, e.g. sessions 1 to 3 chained, 4 and 5 separately, 6 to 8 chained; and
  **Run plan**. The **Settings** above the plan are used by every run in it; choose them
  before **Run plan**. Chrome and Edge ask
  once for permission to save into the animal folder. The steps run one after another;
  each session's results are written, and its current result updated, as soon as it is
  done. If a stage fails or is cancelled the plan stops, keeps what is written, and
  leaves the unfinished steps in the plan; the run file and History give the error (a
  failed cell-discovery worker reads "Cell discovery failed: …"). **Back to setup** in the header returns to
  the setup page. A rig with two Miniscopes gives one session per Miniscope; run those as
  **Separate**.
- **Current result.** A session's newest result is its current one. Older results are
  kept; **Set current** in its results makes an older one current again.
- **View results.** Opens a result in the viewer as it looked right after its run:
  the cells over the field of view (**Mean** or **Max** image), the QC table, a
  clicked cell's footprint and trace, the History plots and event log, the stages that
  ran and the flat field, in the same tabs (the first, **Result**, says what was
  saved; the strip shows the traces being read). It is read-only: to Discover or Extract again, start a new run
  from the table. **Back to setup** returns to the table. Exports written before
  format 10 (v2.24.0 and older) are refused with the reason: run those sessions again.
- **Show factors** (Result tab, **Advanced**): for the curious and for debugging the
  factor route. The field of view shows the run's factors instead of the cells: **Raw**
  (the frame read again from the recording and preprocessed as the Final settle reads
  the file, on every frame), **Rebuilt** (the frame rebuilt from
  the factors), **Difference** ((raw − rebuilt) / σ with Discover's noise map, fixed
  ±3σ; the white line over Raw, Rebuilt and Difference is the run's region always in view:
  Raw shows the whole frame, the run read only the pixels inside) and **Leftover** (where the rank cut dropped signal rather than noise, per window
  or, after **Scan**, over the session: 0 is noise only, orange is structure the cut
  dropped, on ±0.5 to start with; the legend gives the window's minimum, median and 99th
  percentile, and dark grey is no data: a pixel missing in some frame of the window, as at
  the motion edge, or constant over it, as outside the lens). Zoom and pan as in the
  field of view: scroll or **-**, **+**, **Fit**, **1:1**, and drag; a click still picks
  the tile under the pointer. The two offset 64 px tile grids can be drawn and
  shaded by rank or explained variance. A clicked tile opens its components in the
  right column, in place of the tabs (**Close** brings them back): the window, the kept
  rank and the share of the tile's energy they explain, the spectrum with the rank cut,
  and one row per kept component, largest first, with its share of the energy, its
  spatial component, its time course over the window (the times on the axis, a line at
  the frame on screen) and how strongly it carries over from one frame to the next
  (lag-1 autocorrelation) against the cut it had to pass to be kept. Images and time
  courses are unit vectors on fixed ranges. Click a row to tint that component over the
  tile on the image. A timeline under the frame slider shows the windows. **Play**
  plays every frame of the session at **Speed** (frames shown per second; the
  recording's rate by default, with its multiple of real time beside it), from the end
  back to the start when **Loop the session** is on; Leftover is one image per window
  and does not play (the line beside **Speed** says so). Raw applies the corrections as they stand at the end of the run
  (the newest flat field, the recorded motion, the final background floor), while the
  compressor read each frame with those of its time: the line above the grid
  checkboxes gives how far apart the two are, in σ, at the frames where the run kept
  the compressor's input (one in 300), and its **?** the 99th percentile and whether
  the frames line up. When the recording cannot be read again (a run without
  look-back, a live stream, a file that changed), Raw and Difference fall back to those
  kept frames only, and the line says why. The figures beside the colour bar are the black and white levels of Raw and
  Rebuilt (the export's fixed range to start with) and the ranges of Difference (±3σ) and
  Leftover (±0.5):
  type a value to change one, and the button beside them puts the fixed range back. They
  never adjust by themselves. The inspector keeps one height in the field of view. The factors live in the browser
  only until the next run starts, in the page that ran them: for any other result the
  toggle is off and says why.
- **Where results go.** Each run gets its own folder below `calab-project/runs/`, with
  each session's export at the session's path (a single recording's at the run folder's
  root):

  ```
  calab-project/
    calab-project.json                     the project: its sessions and the plan
    calab-index.json                       a cache of the runs (rebuilt when lost)
    runs/2026-11-28_09-14-03_cala/
      calab-run.json                       the run: settings, inputs, stages, results, record
      2026_11_10/14_02_33/My_V4_Miniscope/
        cala-export.npz                    the usual export, for this session's frames
  ```

  **Choose another folder...** saves the results elsewhere. A renamed session folder is
  recognised by its start time and frame count; a folder that is gone is marked missing.
  Project files of an older version are not read: such a project opens read-only. Move its
  `calab-project/` folder away and run the sessions again.

- **Reopening.** Chrome and Edge list **Recent projects** on the start screen: one click
  (and a permission prompt) reopens one. Other browsers pick the folder again; there each
  run downloads a zip of its run folder (with the project file), to unpack into the
  picked folder.
- **Saved in browser storage.** Until the project file can be written to the folder (before
  the first Run's permission, or always in Firefox and Safari), the plan, the project
  defaults and the session settings are kept in the browser, and come back when the same
  folder is opened again, even after a reload. In Firefox and Safari a run's file is also
  kept in the browser until its zip downloads: if the tab closes or crashes during the run,
  the next open of the project offers **Download run file**, and the step it was running
  stays in the plan.

A run can start from the footprints of a past run (**Start from footprints of a past
run** on the setup page, see above). Matching cells across Separate runs comes in a later
version. Details:
[docs/projects.md](docs/projects.md).

### Joint runs: session boundaries

In a Joint run the History plots and the cell trace mark where each session
starts. At each boundary cala lines the new session up with the previous one (it
finds a rotation of up to 3° and a shift of up to 40 px), and adjusts its background
and noise estimates to the new session's brightness, so a change of LED level or a
remounted scope does not show up as a baseline bump in the traces. The run's History
lists what was done at each boundary ("session boundary"). The cells' brightness is
not equalised between sessions: if the light changed, traces stay in camera units.

cala also checks each boundary and flags it **ok**, **warning** or **failed**, with the
reason (hover the badge). It looks at three things, each against what the same
recording does within a session: whether the new session lines up with the previous
one (a failed alignment usually means the sessions do not show the same field of
view, or moved further than cala searches); whether the brightness and noise
corrections held over the next 30 s; and whether the cell library carried over (a
burst of new cells, or many cells going silent at once, after the boundary). The
outcome checks need 30 s after the boundary, so the flag says "ok so far" until then.
The flag shows on the session's row in the project table, in the run's session list,
in History ("boundary check"), on the cell trace's boundary line (orange: warning,
red with "!": failed) and in the saved results. For a failed boundary, run those
sessions **Separate** instead: **Re-plan as Separate** on the badge puts them into the
run plan that way (it never switches by itself).

## Reading the quality-control indicators

**Convergence status** (the mark and word beside the rail's **Cells**, with the
convergence plot in the Run tab; hover the mark for the reason). Cell discovery does not stop on long
recordings, so "converged" means the cells already found stopped changing, not that
no new cells appear.

- **waiting** (Waiting for cells): nothing to judge yet.
- **still finding**, in one of two states (the tooltip names it): **Discovering cells**,
  less than two minutes of history, or most cells are under a minute old; or **Cells still
  changing**, some cells' footprints or traces are still changing against 1 to 2 minutes
  ago, or churn is high (the tooltip says how many).
- **converged** (✓): at least 85% of cells are stable and churn is under 3.5% of the
  library per minute, over the last two minutes. The rate of new cells is shown but
  never blocks this. It says nothing about cells Cala cannot see.
- **set frozen** during the Final settle and **final** after it: Discover's cell set is
  fixed, so the word says the stage, not a verdict.

**QC tab.** At the top, a bar splits the cells into **pass**, **fail** and **not
measured**; the buttons under it carry the counts and filter the table (click the
active one again, or **All**, to show every cell; a click on the bar's part does the
same). One row per cell, failing cells first: the cell id with its status mark (a
dot: pass, a diamond: fail, a ring: not measured), its peak SNR as a bar with the pass
threshold tick, then four key columns: **Flag** (why it is flagged: low SNR,
duplicate?, pair, motion), neighbour r (with a link to that neighbour), trace fidelity
(proj r) and motion R². **Columns ▾** adds the others (vif, footprint error, events
per minute, age, still moving, slow-loop status). Figures are right-aligned. A cell is
**not measured yet** until it has about a minute of trace history. While a run is
under way, and until Extract's QC lands, a fail is **provisional**: it is drawn muted
and outlined ("low SNR · provisional"), not red, because the live numbers read lower
than Extract's and a few late-found cells fail that pass later. If Extract's QC fails,
the verdicts stay provisional and the note says so. A run with no Extract
(Discover only, or a live stream) is final at its end, from Discover's traces. The pass/fail rule is: peak SNR of
at least 5, and not the weaker of two overlapping cells whose traces correlate above
0.8. During Discover the peak SNR is read on each cell's trace over the current session so
far, from the session's start (or the first frame the trace view still holds) to now. Values
are refreshed a few cells at a time (in a 10-minute session of 400 cells, each about every
30 s of recording; less often in long sessions), and all of them when Discover ends. Until a cell has a minute of trace in the session (a new cell, or the first
minute of a session in a Joint run), it is read on its last minute. After Extract, it is
recomputed on the extracted traces over the whole recording, or over each session in that
session's export. The Cell tab's SNR tooltip names the frames the value was measured on. A
clean cell that happens to be quiet for a minute does not fail on a low SNR.

| Verdict or flag       | Meaning                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| passes                | Peak SNR at least 5 and no duplicate verdict.                                                                                                    |
| low SNR               | Peak SNR below 5: events barely rise above the noise. Fails.                                                                                     |
| possible duplicate of | Overlaps a stronger cell whose trace correlates above 0.8: a likely split or duplicate. Fails.                                                   |
| trace follows motion  | The trace tracks the frame's rigid shift (r squared above 0.2): sensor-gain shimmer or a motion artifact. Shown as a flag, does not fail a cell. |

Other columns (trace fidelity, expected crosstalk, shape descriptors) are colour
scales or descriptions, not pass marks.

## The flat field

Each sensor pixel has its own gain (about 5% SD). Registration moves the image over
the sensor, and traces that pick up this fixed pattern follow the motion. Cala
estimates the pattern from the recording's own motion:

- It needs about **150 s** of recording with motion before the first map. The
  frames before that are uncorrected, and the frame where the map switches on is
  recorded in the run (Flat field tab, export `meta_json`). Later refinements come about
  every 60 s and are small.
- The **Flat field** tab shows the map on a fixed 0.9 to 1.1 scale, with a badge for its
  state (Estimating, Estimated, Reused, Skipped, Off). Until there is a map the image is a
  striped placeholder and a **First map** meter counts the seconds of recording seen,
  out of 150.
  The flat field is on by default. To run without it, untick **Divide out the
  sensor gain map** (takes effect at the next Restart) or open the page with
  `?flatfield=0`.
- The map is cached in your browser (IndexedDB) so the next recording from the same
  sensor starts corrected. The cache key is a serial number from `metaData.json`
  when it has one. Stock Miniscope metadata has none, so the key is then the folder
  name, and a renamed folder starts from scratch. A map is never reused for a
  different frame size.
- Extract uses Discover's newest map from frame 0.

## Testing with a simulated stream

To try the live source without an acquisition board, replay a recording as if
it were arriving live. From a CaLab checkout (Node 22.18 or newer):

```sh
npm run sim-stream -- /path/to/recording
```

The path can be a Miniscope AVI folder (replays real data as if live) or a
minisim recording (the sim directory, or its `daq/` folder). The command prints
a `ws://localhost:8765` address. Paste it into the start page's live-source
field and press **Set up stream**, then **Run** (or open the app with `?live=ws://localhost:8765`).

Useful options: `--fps 30` (default: the rate in the recording's metadata),
`--loop` (start over at the end, for as long as you like), `--start 2000`
(begin at that frame), `--frames 1000` (stop after that many) and `--port`
if 8765 is taken. Press Ctrl+C to stop the stream. The recording is only read,
never changed. See the README for the protocol and the full option list.

## Sharing a recording

The **Run** tab of an opened recording (not a live source) has a **Share data**
button, shown when the app is connected to the CaLab community backend. It shares the
recording through CaLab storage, into your personal space or one of your labs. Who sees it:
you, the members of that lab (if you pick one) and the CaLab team; nothing is public. The
CaLab team reviews each share, then backs it up to the lab server. Tick **The CaLab team may
use this recording to develop and benchmark CaLab tools** to allow that (off by default).

Nothing is uploaded until you sign in with your email, fill in the form (title, indicator,
species, brain region, scope) and tick both consent boxes. The raw frames are then compressed
without loss in the browser (about 1.65x smaller) and uploaded with `timeStamps.csv` (if the
recording has one) and the file names, never folder paths. A share holds up to 500 GB, and
you can have 3 shares uploading or awaiting review at a time; the form says when a limit is
reached. **My shared recordings** lists your cala shares with their status (uploading,
awaiting review, approved, backed up, rejected, deleted) and lets you delete one at any time;
the Storage page (linked there) manages all your shares and your labs.

## Known limitations

- **Beta.** Expect rough edges, and check the results against your own data.
- **Footprints still changing.** At the end of a 20-minute pass about 1 footprint in 10
  may still be changing; the convergence status beside the rail's **Cells** says where a run stands.
- **Somatic footprints only.** Cala looks for compact, single-peaked cell bodies, not
  dendrites or neuropil.
- **Gain stability over days is untested.** The cached flat field assumes the sensor's
  pixel gain does not change between sessions; this has not been checked across days.
- **Offline throughput.** Throughput depends on the machine and on whether WebGPU is
  available. On an Apple-silicon laptop, Chrome with WebGPU ran roughly 175 to 215
  frames/s on a 600 x 600 recording and CPU-only runs about 110 to 160. Extract
  repeats the walk, so a long recording takes a while.
- **Live acquisition is in beta.** The live-source field on the start page
  streams frames from a WebSocket (see the README). Apart from
  [testing with a simulated stream](#testing-with-a-simulated-stream), it is not
  covered by this guide. A stream keeps its factors in the browser's storage, about
  55 MB per 1,000 frames at 600 x 600 (about 2 GB for 30 minutes at 20 fps), with no
  check of free space; if a write fails, the stream ends with Discover's cells and
  traces, without the Final settle and Extract. Its export (format version 10)
  holds the live traces as `traces_live` beside Extract's `traces`.
- **Everything stays in the tab.** Closing the page discards a run that was not
  exported.

## Reading the run history in Python

The `.npz` export (format version 2 and later) holds the History view's bins and the run's
event log. `meta_json["history"]` describes the layout: for each level `k` its bin
width `bin_s` and first bin time `t0_s` (stream seconds, frame / sampling rate), and
for each series its `key`, `label`, `unit`, and initial and final display range.

```python
import json
import numpy as np

z = np.load("<folder>_cala.npz")
meta = json.loads(z["meta_json"].tobytes())
hist = meta["history"]
keys = [s["key"] for s in hist["series"]]

def series(key, level=None):
    """Bin start times (s) and (min, max, mean, last) of one series; NaN = empty bin."""
    levels = hist["levels"]
    lv = levels[-1] if level is None else next(l for l in levels if l["k"] == level)
    bins = z[f"history_L{lv['k']}"][keys.index(key)]  # [n, 4]
    t = lv["t0_s"] + lv["bin_s"] * np.arange(bins.shape[0])
    return t, bins

t, b = series("shift_dy")            # the coarsest level covers the whole run
peak = np.nanmax(b[:, 1])            # extrema survive every level
events = json.loads(z["run_events_json"].tobytes())
ranges = [e for e in events if e["kind"] == "range"]
```

The finest level (`history_L0`, 1 s bins) covers the newest 68 minutes; each coarser
level (4x wider bins) reaches further back, and the coarsest always covers the whole
run.
