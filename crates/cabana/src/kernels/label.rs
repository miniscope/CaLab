//! Connected components of a set of bins on the arena grid.

/// Components of the bins where `inside` is true on an `nx × ny` row-major
/// grid, with 4-connectivity (bins sharing an edge). Each component lists its
/// bins ascending; components are ordered by their first bin.
pub fn components(inside: &[bool], nx: usize, ny: usize) -> Vec<Vec<usize>> {
    let mut seen = vec![false; inside.len()];
    let mut out = Vec::new();
    let mut stack = Vec::new();
    for start in 0..inside.len() {
        if !inside[start] || seen[start] {
            continue;
        }
        let mut comp = Vec::new();
        seen[start] = true;
        stack.push(start);
        while let Some(b) = stack.pop() {
            comp.push(b);
            let (ix, iy) = (b % nx, b / nx);
            let mut visit = |n: usize| {
                if inside[n] && !seen[n] {
                    seen[n] = true;
                    stack.push(n);
                }
            };
            if ix > 0 {
                visit(b - 1);
            }
            if ix + 1 < nx {
                visit(b + 1);
            }
            if iy > 0 {
                visit(b - nx);
            }
            if iy + 1 < ny {
                visit(b + nx);
            }
        }
        comp.sort_unstable();
        out.push(comp);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagonal_neighbours_are_separate() {
        // 1 0 1
        // 0 1 1
        let inside = [true, false, true, false, true, true];
        let c = components(&inside, 3, 2);
        assert_eq!(c, vec![vec![0], vec![2, 4, 5]]);
    }

    #[test]
    fn rows_do_not_wrap() {
        let inside = [false, true, true, false];
        assert_eq!(components(&inside, 2, 2), vec![vec![1], vec![2]]);
    }
}
