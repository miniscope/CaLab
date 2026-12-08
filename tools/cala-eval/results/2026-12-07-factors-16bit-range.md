# Factors of 16-bit recordings: the quantizer's range (7 Dec 2026)

Question: do the factors (`compress`) clip 16-bit recordings? The compress worker stores each preprocessed frame as
`round(value × quant)` in `i16` before the SVD, and `quant` was the constant 64 for every recording: a step of 1/64
grey level and a range of ±32767 / 64 ≈ ±512 grey levels. The preprocessed frame is a sample less its floor (give or
take the flattening), in the recording's own grey levels; nothing rescales 16-bit frames before the feed
(`pipeline-stages.ts` reads `Uint16Array`, `fast-loop.ts` hands the back half's output to `CompressFeed.push`).

## Answer

- **Yes, real.** On a 16-bit recording any preprocessed value beyond ±512 grey levels clipped in the factors: the
  bright part of large events, so the Final settle on factors and the history review saw flattened peaks. An 8-bit
  recording cannot reach the limit (its preprocessed values stay within ±255).
- **Fix:** `quant` follows the recording's bit depth, `2^(14 − bit depth)` (`compress::quant_for_bit_depth`, WASM
  `compressQuant`): the range is twice the samples' full scale at a power-of-two step. 8-bit stays 64 (bit-identical:
  same constant), 16-bit is 1/4 (a step of 4 grey levels, ±131068).
- Discover's reservoir is not affected: it stores z-scores (value over the noise σ) × 16, a range of ±2048 σ.

## Measurement

The sim `static_s5` (gt110, 600 × 600 px, first 1,000 frames) scaled by an integer gain G into `u16` (G = 16: a 12-bit
range, G = 64: 14-bit), through the preprocessing chain at its 20 fps defaults (`Preprocessor::process_frame`, no
motion), every finite output sample quantized at 64 and at 1/4:

| gain      | preprocessed range, grey levels | clipped at quant 64 (±512)     | clipped at quant 1/4 | largest error at 1/4 |
| --------- | ------------------------------- | ------------------------------ | -------------------- | -------------------- |
| 1 (8 bit) | −21.6 … 93.3                    | 0                              | 0                    | 2.0                  |
| 16        | −345.9 … 1493.6                 | 167,406 of 3.6 × 10⁸ (0.047 %) | 0                    | 2.0                  |
| 64        | −1383.7 … 5974.3                | 46,239,462 (12.8 %)            | 0                    | 2.0                  |

The clipped samples are the brightest ones, the peaks of events. The step of 4 grey levels adds 4²/12 ≈ 1.3 grey
level² of rounding variance, in the factors only (Extract reads the file). For data that fill the 16-bit range (the
scaled sims here) that is far below the noise. When an unscaled 10–12-bit sensor value sits in a `u16` container, the
step of 4 can be comparable to the noise σ: the quantizer follows the container's bit depth, not the sensor's. Not
measured on such data.

The measuring program was a throwaway binary linking the crate; its whole logic is the paragraph above. The unit test
`compress::tests::the_quantization_range_follows_the_bit_depth` and `run-cells.test.ts` ("quantizes a 16-bit recording
on a range that holds its values") hold the contract.

## Not measured

- No paired seeds 5–9 evaluation: every sim and every real recording in `cala-data` is 8-bit, where the change is
  bit-identical by construction (the same constant reaches the same code). `qc_eval` reads 8-bit AVI only.
- No 16-bit recording was run end to end.
- No 10–12-bit data in a 16-bit container, where the step of 4 may matter.
