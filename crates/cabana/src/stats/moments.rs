//! Mean and standard deviation of a null distribution, accumulated one value at a time
//! (Welford), so the engine reports them without keeping the null values.
//!
//! Values pushed in one order give the same bits on every target. Merging two runs
//! ([`NullMoments::merge`], Chan et al.) agrees with the one-piece run to rounding,
//! not bit for bit; the counts and p-values of the merged runs are exact.

/// Running moments of the finite null values of one test.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct NullMoments {
    /// Finite values pushed.
    pub n: u32,
    /// Their mean (0 before any value).
    pub mean: f64,
    /// Sum of squared deviations from the mean.
    pub m2: f64,
}

impl NullMoments {
    /// Adds one null value; a non-finite value is dropped.
    pub fn push(&mut self, x: f64) {
        if !x.is_finite() {
            return;
        }
        self.n += 1;
        let d = x - self.mean;
        self.mean += d / f64::from(self.n);
        self.m2 += d * (x - self.mean);
    }

    /// The moments of two disjoint sets of values.
    pub fn merge(self, other: Self) -> Self {
        if other.n == 0 {
            return self;
        }
        if self.n == 0 {
            return other;
        }
        let (na, nb) = (f64::from(self.n), f64::from(other.n));
        let n = na + nb;
        let d = other.mean - self.mean;
        Self {
            n: self.n + other.n,
            mean: self.mean + d * nb / n,
            m2: self.m2 + other.m2 + d * d * na * nb / n,
        }
    }

    /// Mean of the null values; `NaN` without any.
    pub fn mean(&self) -> f64 {
        if self.n == 0 {
            f64::NAN
        } else {
            self.mean
        }
    }

    /// Sample standard deviation (`n − 1` in the denominator); `NaN` below two values.
    pub fn sd(&self) -> f64 {
        if self.n < 2 {
            f64::NAN
        } else {
            (self.m2 / f64::from(self.n - 1)).sqrt()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(v: &[f64]) -> NullMoments {
        let mut m = NullMoments::default();
        v.iter().for_each(|&x| m.push(x));
        m
    }

    #[test]
    fn known_answer_and_merge() {
        let m = of(&[2.0, 4.0, f64::NAN, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0]);
        assert_eq!((m.n, m.mean()), (8, 5.0));
        assert!((m.sd() - (32.0f64 / 7.0).sqrt()).abs() < 1e-15);
        let merged = of(&[2.0, 4.0, 4.0]).merge(of(&[4.0, 5.0, 5.0, 7.0, 9.0]));
        assert_eq!(merged.n, 8);
        assert!((merged.mean() - 5.0).abs() < 1e-15 && (merged.sd() - m.sd()).abs() < 1e-14);
        assert!(of(&[]).mean().is_nan() && of(&[1.0]).sd().is_nan());
    }
}
