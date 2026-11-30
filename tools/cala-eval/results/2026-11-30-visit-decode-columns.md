# Visit job decode in bulk, columns once per visit (30 Nov 2026)

Question: steps C3 and C4 of the visits speed plan (`~/Projects/cala-data/runs/visits-speed/PLAN.md`, PR 2).
Decoding a visit job read its `f32`, `f64`, `u32` and `u64` arrays one bounds-checked element at a time, and a
visit rebuilt every cell's `Column` and that column's moat-block sums for each of its 3–26 problems. Can both
become cheaper without changing a bit?

Answer: **yes.** Result hashes and `work` are equal on all 2,463 captured visit jobs, and the `qc_eval` output is
identical on `v3_motion_s5`. Decoding a job takes 0.12–0.22 of its time before. The visit itself is 5 % faster in
Discover and 11–13 % faster in the sim's settle sets. It is unchanged to 2 % faster in the workshop's settle sets.
Decode and visit together, replayed jobs take 6–22 % less time natively.

## 1. The change

- **Bulk decode (C3).** `Reader::f32s`, `f64s`, `u32s` and `u64s` check the length once, take the whole slice, and
  convert fixed-size chunks with `from_le_bytes`. `i16s` already worked this way, and `Writer::put_all` encodes
  the same way. The values are the same bits, and a short buffer is refused at the same points. The wire format is
  unchanged. The worker's decode is the WASM `VisitWorker.run`: `visit-worker.ts` hands the bytes over unread, so
  there is no TypeScript decode to change.
- **Block sums with the column (C4).** `Column::of` also computes the support summed per moat block
  (`block_sums`, the loop `Problem::new_reusing` ran for every column of every problem) and tags the result with
  its grid. The problem builder reads those sums when its grid is that same `Arc`, and computes them otherwise.
  `work` still counts the sums once per column per problem.
- **Columns once per visit (C4).** `SlowLoop::columns` takes the working set's columns from a visit memo
  (`ColumnMemo`, by cell id). Each hit is checked against everything `Column::of` reads: the cell's support,
  filtered values, moat blocks and moat levels, and the grid. A changed cell, a proposal that reuses an id, or
  another grid gets a fresh column. The memo is cleared with the other visit memos and on a new noise map. It is
  off when the visit memos are off (`set_reuse(false)`, the tests' plain path).

## 2. Gates

Arms: A is #649 (`origin/perf/visit-load-path` `6fe06cf5`; its `crates/` equal `6ad42c6f`, which became `main`
`9900d2f4`). B is this branch. Both were built with `cargo build --release --example qc_eval`. The replay builds
carry harness lines that are not in this change (`scripts/harness.py`). `VisitJob::retarget` takes the runner's
noise generation, so settle jobs replay, as in #649's gates. `--replay-jobs` also times `VisitJob::from_bytes`
(the fastest of the repetitions) in a `decode_ms` column, because the replay's `ms` times only `runner.run`, and
C3 happens before that. Since then, `main` has also merged #651 (preprocess) and #648 (`qc_eval
--settle-visit-rate`, a `shard.rs` helper outside the visit). Neither touches the code this change measures. The
rebased commits have the same patch ids.

### 2.1 Replay (gate 1) and native timing (gate 3)

`scripts/replay_ab.sh` runs A and B alternately (A B A B), one process at a time on one heavy slot, three
repetitions per job in each process. The load average was 3–33 (other agents' runs). For each job, the table takes
the fastest of each arm's timings, then sums over the jobs. Working visits are as in #649's note.

| job set               | jobs | hashes and `work` equal | visit, A ms | visit, B / A | B / A, working visits | decode, A ms | decode, B / A | visit + decode, B / A |
| --------------------- | ---: | ----------------------- | ----------: | -----------: | --------------------: | -----------: | ------------: | --------------------: |
| sim Discover          |  286 | yes                     |       9,335 |        0.951 |                 0.951 |          198 |         0.215 |                 0.936 |
| sim `b16-full`        |  506 | yes                     |       3,574 |        0.892 |                 0.890 |          495 |         0.167 |                 0.804 |
| sim `b600-stats`      |  525 | yes                     |       4,455 |        0.867 |                 0.868 |          585 |         0.160 |                 0.785 |
| workshop Discover     |  478 | yes                     |      24,301 |        0.950 |                 0.950 |          420 |         0.197 |                 0.937 |
| workshop `b16-full`\* |  351 | yes                     |       5,164 |        0.997 |                     – |          776 |         0.119 |                 0.881 |
| workshop `b600-stats` |  317 | yes                     |       6,939 |        0.981 |                 0.982 |          846 |         0.128 |                 0.889 |

**Gate 1 passes** on all 2,463 jobs. In every run of either arm, every job gives the same hash and `work`. A's also
equal #649's own branch replays (`visit-load-path/rp/*_branch1`).

\* The first two pairs on workshop `b16-full` disagreed (B / A per pair 0.94 and 1.13, at load averages 13–26).
Three more pairs ran (`scripts/replay_ws_b16.sh`). The row gives the fastest of 15 timings per job and arm: 0.997.
At the lowest load (pairs 3 and 4) the per-pair ratios are 0.99 and 1.00. On this set, the visit part of the change
is neutral: few problems per visit leave little for the memo to save.

How the change splits:

- **Decode.** Bulk reads remove 78–88 % of a job's decode time. The settle jobs gain most, because they ship the
  most `f32`/`f64` statistics.
- **Visit.** The column memo gains most where a visit builds many problems: the sim's settle visits, and Discover
  (5 %). The plan estimated C4 at D −6 %, S and W −3 %. The sim's settle sets gain more than estimated (11–13 %) and
  the workshop's settle sets less (0–2 %).

### 2.2 `qc_eval` identity (gate 2)

The case is #649's (`visit-load-path/scripts/identity.sh`): plain step (no jobs), the app's shipped arm with
look-back and the settle on factors, `--motion`, `v3_motion_s5`, 4,800 frames, seed 5. B ran it once
(`scripts/identity.sh`). Its output was compared with #649's output of the same case from #649's own build
(`identity/sim_motion_s5/branch-6ad42c6f`). `cmp_runs.py` finds the 39 files **identical after the wall-time
mask**. Only `run.log` (elapsed seconds, frames per second, cost percentiles) and the `/usr/bin/time` output
differ. **Gate passes.** Plain step decodes no jobs, so this gate covers C4. C3 is covered by gate 1 and by gate 4.

### 2.3 Byte round trip (gate 4)

- `wire::tests::slices_read_back_bit_for_bit_and_refuse_a_short_buffer` covers the reader:
  - it reads back, bit for bit, what the writer wrote: NaN payloads, `±0.0`, infinities, subnormals, empty slices;
  - it stops where element-by-element reads stop;
  - it refuses the buffer cut at every byte;
  - it refuses a length past the end before allocating.
- `a_result_from_elsewhere_or_a_bad_buffer_is_an_error` checks that a real decoded visit job encodes to the same
  bytes.
- The memo and the block sums have their own tests:
  - `column_memo_gives_column_of_bitwise` checks changed cells, a proposal under an existing id, and another grid;
  - `column_sums_are_the_problem_builders_sums` compares problems from columns with, without and with
    foreign-grid sums against `reference_new`;
  - `visit_reuse_matches_the_plain_computation` compares the memo on and off end to end.
- No TypeScript round-trip test was added, because the job decode is in WASM only. The vitest that runs
  visits on two WASM `VisitWorker`s (`visit-workers.test.ts`, "discovers cells with visits run on two
  VisitWorkers") exercises the bulk decode in the WASM build, and it passes.

### 2.4 Headed Chrome

Not run. The machine was saturated (load average up to 33, the heavy slots in use by other agents), so a quiet
A B A B could not be had. Expect smaller gains in Chrome than in section 2.1 for the visit part. The decode gain
should carry over, because the per-element bounds checks and `Option` collection it removes cost at least as
much in WASM.

## 3. Limits

- Native timings on a shared, heavily loaded machine. Ratios within one interleaved sequence count. Absolute ms
  are indicative, and one set needed extra pairs to settle.
- One sim and one real recording, one seed each. The change is bitwise, so more seeds would only repeat gate 1.

Files: `~/Projects/cala-data/runs/visit-decode-columns/`:

- scripts: `scripts/harness.py`, `scripts/replay_ab.sh`, `scripts/replay_ws_b16.sh`, `scripts/ab_cmp.py`,
  `scripts/identity.sh`;
- outputs: `rp/`, `identity/`.

`python3 scripts/ab_cmp.py` prints the table of section 2.1 from the first two pairs.
