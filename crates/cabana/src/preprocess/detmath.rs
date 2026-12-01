//! `exp`, `sin` and `cos` from field operations only.
//!
//! The system math library and the wasm32 build's can differ in the last
//! bit, which would split native and browser results. Addition,
//! multiplication, division and `sqrt` are correctly rounded on every
//! target, so functions built from them alone are bit-identical everywhere.
//! Accuracy is a few ulp, ample for smoothing weights and rotations.

use std::f64::consts::{LN_2, PI};

/// `ln 2` as a high part with trailing zero bits, so `k × LN2_HI` is exact for
/// the `|k| < 1100` that occur, and the rest.
const LN2_HI: f64 = 6.931_471_803_691_238e-1;
const LN2_LO: f64 = 1.908_214_929_270_588e-10;

/// `e^x` for finite `x`: range reduction to `[−ln2/2, ln2/2]`, then a Taylor
/// series. Returns 0 below `−745` and infinity above `709`.
pub fn exp(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if x < -745.0 {
        return 0.0;
    }
    if x > 709.0 {
        return f64::INFINITY;
    }
    let k = (x / LN_2).round_ties_even();
    let r = (x - k * LN2_HI) - k * LN2_LO;
    let mut term = 1.0;
    let mut sum = 1.0;
    for n in 1..=18 {
        term = term * r / f64::from(n);
        sum += term;
    }
    scale_pow2(sum, k as i32)
}

/// `v × 2^k` by two exact power-of-two multiplications (one alone overflows
/// the exponent range for `|k| > 1022`).
fn scale_pow2(v: f64, k: i32) -> f64 {
    let half = k / 2;
    v * pow2(half) * pow2(k - half)
}

fn pow2(k: i32) -> f64 {
    f64::from_bits(((1023 + i64::from(k)) as u64) << 52)
}

/// The sine and cosine of `deg` degrees, exact at multiples of 90.
pub fn sin_cos_deg(deg: f64) -> (f64, f64) {
    let quarter = (deg / 90.0).round_ties_even();
    let r = (deg - quarter * 90.0) * (PI / 180.0);
    let r2 = r * r;
    let (mut s, mut c) = (r, 1.0);
    let (mut ts, mut tc) = (r, 1.0);
    for n in 1..=12 {
        let a = f64::from(2 * n);
        tc = -tc * r2 / (a * (a - 1.0));
        ts = -ts * r2 / (a * (a + 1.0));
        c += tc;
        s += ts;
    }
    match (quarter as i64).rem_euclid(4) {
        0 => (s, c),
        1 => (c, -s),
        2 => (-s, -c),
        _ => (-c, s),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exp_matches_the_system_library_closely() {
        for i in -400..=400 {
            let x = f64::from(i) * 0.137;
            let (a, b) = (exp(x), x.exp());
            assert!(
                (a - b).abs() <= 4.0 * f64::EPSILON * b,
                "exp({x}): {a} vs {b}"
            );
        }
        assert_eq!(exp(0.0), 1.0);
        assert_eq!(exp(-1000.0), 0.0);
        assert!(exp(1000.0).is_infinite());
        assert!(exp(f64::NAN).is_nan());
    }

    #[test]
    fn sin_cos_are_exact_at_quarter_turns_and_close_elsewhere() {
        for (deg, s, c) in [
            (0.0, 0.0, 1.0),
            (90.0, 1.0, 0.0),
            (180.0, 0.0, -1.0),
            (270.0, -1.0, 0.0),
            (-90.0, -1.0, 0.0),
            (360.0, 0.0, 1.0),
        ] {
            assert_eq!(sin_cos_deg(deg), (s, c), "{deg}");
        }
        for i in -720..=720 {
            let deg = f64::from(i) * 0.5 + 0.1;
            let (s, c) = sin_cos_deg(deg);
            let rad = deg.to_radians();
            assert!((s - rad.sin()).abs() < 1e-14, "sin {deg}");
            assert!((c - rad.cos()).abs() < 1e-14, "cos {deg}");
        }
    }
}
