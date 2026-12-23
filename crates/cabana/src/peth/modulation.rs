//! The PETH modulation index, as the CaBaNA framework's `MetricResult.modulation_index`.

use super::PethStatistic;

/// `(R − B) / (R + B)` of the event-averaged response mean `R` and baseline mean `B`, in
/// [−1, 1]: the relative size of a response. Compare groups on it beside the response (the
/// absolute change), not on the studentised value or its p-value, which also grow with the
/// event rate and the number of events. Defined for non-negative neural signal (events);
/// `NaN` where either mean is negative (a fluorescence trace), not finite, or both are 0.
pub fn modulation_index(response: f64, baseline: f64) -> f64 {
    let total = response + baseline;
    if response >= 0.0 && baseline >= 0.0 && total > 0.0 {
        (response - baseline) / total
    } else {
        f64::NAN
    }
}

impl PethStatistic<'_> {
    /// The modulation index of `cell` at the observed alignment: [`modulation_index`] of the
    /// mean over events of the response-window and baseline-window means.
    pub fn modulation_index(&self, cell: usize) -> f64 {
        let n = self.events.len();
        if n == 0 {
            return f64::NAN;
        }
        let mut w = vec![0.0; self.geom.len()];
        let (mut base, mut resp) = (0.0, 0.0);
        for &e in &self.events {
            self.gather(cell, e, 0, &mut w);
            let (b, r) = self.window_means(&w);
            base += b;
            resp += r;
        }
        modulation_index(resp / n as f64, base / n as f64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_answers() {
        assert_eq!(modulation_index(3.0, 1.0), 0.5);
        assert_eq!(modulation_index(0.0, 2.0), -1.0);
        assert!(modulation_index(0.0, 0.0).is_nan());
        assert!(modulation_index(1.0, -0.5).is_nan());
        assert!(modulation_index(f64::NAN, 1.0).is_nan());
    }
}
