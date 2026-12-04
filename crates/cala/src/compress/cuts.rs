//! Where the compression windows of a recording start when it has several
//! sessions (a Joint run): no window spans a session boundary, and no window
//! is one frame long.

use std::fmt;

/// Why [`window_cuts`] refused a layout.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WindowCutError {
    /// The window is below 3 frames: the one-frame-tail rule needs a window
    /// that can give up a frame and stay at 2 or more.
    WindowTooShort(usize),
    /// The recording has no frame.
    NoFrames,
    /// A session start is not above the one before it, or not below the
    /// frame count.
    BadStart(usize),
    /// The session starting at this frame is one frame long: it cannot be a
    /// window of two or more frames on its own.
    OneFrameSession(usize),
}

impl fmt::Display for WindowCutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WindowTooShort(w) => write!(f, "a window of {w} frames: at least 3"),
            Self::NoFrames => write!(f, "no frames"),
            Self::BadStart(s) => write!(
                f,
                "session start {s}: starts must rise and lie below the frame count"
            ),
            Self::OneFrameSession(s) => write!(f, "the session at frame {s} is one frame long"),
        }
    }
}

impl std::error::Error for WindowCutError {}

/// The first frame of every compression window of a recording of `frames`
/// frames whose sessions start at `session_starts` (stream frames; frame 0
/// may be listed or left out), for windows of `window` frames.
///
/// Guarantees, for a successful result `w` (ascending, `w[0] == 0`; window
/// `i` covers `w[i]..w[i + 1]`, the last one `w[last]..frames`):
/// - every session start is a window start, so no window holds frames of
///   two sessions;
/// - inside a session, windows of `window` frames run from the session's
///   first frame and the remainder is the session's last, shorter window;
/// - when that remainder would be 1 frame, the window before it ends one
///   frame early, so the session's last two windows are `window - 1` and 2
///   frames; no window is shorter than 2 frames;
/// - with no session start besides 0 and a remainder other than 1, the
///   windows are the plain `0, window, 2 window, ...` grid.
pub fn window_cuts(
    session_starts: &[usize],
    frames: usize,
    window: usize,
) -> Result<Vec<usize>, WindowCutError> {
    if window < 3 {
        return Err(WindowCutError::WindowTooShort(window));
    }
    if frames == 0 {
        return Err(WindowCutError::NoFrames);
    }
    let mut starts = vec![0usize];
    for &s in session_starts {
        if s == 0 && starts.len() == 1 {
            continue;
        }
        if s <= *starts.last().unwrap() || s >= frames {
            return Err(WindowCutError::BadStart(s));
        }
        starts.push(s);
    }
    let mut cuts = Vec::new();
    for (i, &s) in starts.iter().enumerate() {
        let end = starts.get(i + 1).copied().unwrap_or(frames);
        let len = end - s;
        if len == 1 {
            return Err(WindowCutError::OneFrameSession(s));
        }
        let full = len / window;
        let rest = len % window;
        cuts.extend((0..full).map(|k| s + k * window));
        if rest == 1 {
            // `len > window` here, so there is a full window to shorten.
            cuts.push(end - 2);
        } else if rest > 1 {
            cuts.push(s + full * window);
        }
    }
    Ok(cuts)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The window lengths of `cuts` over `frames` frames.
    fn lengths(cuts: &[usize], frames: usize) -> Vec<usize> {
        cuts.windows(2)
            .map(|w| w[1] - w[0])
            .chain(std::iter::once(frames - cuts[cuts.len() - 1]))
            .collect()
    }

    #[test]
    fn one_session_is_the_plain_grid() {
        assert_eq!(window_cuts(&[], 1800, 600).unwrap(), vec![0, 600, 1200]);
        assert_eq!(
            window_cuts(&[0], 1750, 600).unwrap(),
            vec![0, 600, 1200],
            "remainder 550: the last window is short"
        );
        assert_eq!(
            lengths(&window_cuts(&[], 1202, 600).unwrap(), 1202),
            [600, 600, 2]
        );
    }

    #[test]
    fn a_one_frame_remainder_moves_a_frame_into_the_last_window() {
        let c = window_cuts(&[], 1201, 600).unwrap();
        assert_eq!(lengths(&c, 1201), [600, 599, 2]);
        // Each session applies the rule on its own: A (4801 frames) and B
        // (601 frames) both end 599 + 2.
        let c = window_cuts(&[4801], 4801 + 601, 600).unwrap();
        let mut want = vec![600; 7];
        want.extend([599, 2, 599, 2]);
        assert_eq!(lengths(&c, 5402), want);
    }

    #[test]
    fn every_session_start_is_a_window_start() {
        // Remainders 200 and 400 (a boundary that is not on the grid).
        let c = window_cuts(&[5000], 9600, 600).unwrap();
        assert_eq!(
            c,
            vec![
                0, 600, 1200, 1800, 2400, 3000, 3600, 4200, 4800, 5000, 5600, 6200, 6800, 7400,
                8000, 8600, 9200
            ]
        );
        assert_eq!(lengths(&c, 9600)[8..10], [200, 600]);
        // A boundary on the grid gives the plain grid.
        assert_eq!(
            window_cuts(&[4800], 9600, 600).unwrap(),
            window_cuts(&[], 9600, 600).unwrap()
        );
    }

    #[test]
    fn a_session_shorter_than_a_window_is_one_window() {
        let c = window_cuts(&[700, 900], 1500, 600).unwrap();
        assert_eq!(c, vec![0, 600, 700, 900]);
        assert_eq!(lengths(&c, 1500), [600, 100, 200, 600]);
        // Two frames are a window; with a one-frame remainder after it the
        // session before is cut 599 + 2.
        let c = window_cuts(&[601, 603], 1203, 600).unwrap();
        assert_eq!(lengths(&c, 1203), [599, 2, 2, 600]);
    }

    #[test]
    fn refuses_layouts_that_need_a_one_frame_window() {
        assert_eq!(
            window_cuts(&[600], 601, 600),
            Err(WindowCutError::OneFrameSession(600))
        );
        assert_eq!(
            window_cuts(&[], 1, 600),
            Err(WindowCutError::OneFrameSession(0))
        );
        assert_eq!(
            window_cuts(&[5, 6], 100, 600),
            Err(WindowCutError::OneFrameSession(5))
        );
        assert_eq!(
            window_cuts(&[], 10, 2),
            Err(WindowCutError::WindowTooShort(2))
        );
        assert_eq!(window_cuts(&[], 0, 600), Err(WindowCutError::NoFrames));
        assert_eq!(
            window_cuts(&[700, 700], 1500, 600),
            Err(WindowCutError::BadStart(700))
        );
        assert_eq!(
            window_cuts(&[1500], 1500, 600),
            Err(WindowCutError::BadStart(1500))
        );
    }

    #[test]
    fn windows_cover_every_frame_once_and_none_is_one_frame() {
        for frames in [2usize, 3, 599, 600, 601, 602, 1199, 1201, 2401] {
            for b in [0usize, 2, 300, 599, 600, 601] {
                let starts: Vec<usize> = if b > 0 && b + 1 < frames {
                    vec![b]
                } else {
                    vec![]
                };
                let c = window_cuts(&starts, frames, 600).unwrap();
                let l = lengths(&c, frames);
                assert_eq!(l.iter().sum::<usize>(), frames);
                assert!(
                    l.iter().all(|&n| (2..=600).contains(&n)),
                    "{frames} {b}: {l:?}"
                );
                assert!(starts.iter().all(|s| c.contains(s)));
            }
        }
    }
}
