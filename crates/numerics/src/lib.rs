//! Numerics shared by the CaLab Rust crates (`calab-cala`, `calab-cabana`).
//!
//! * [`linalg`]: Householder QR, a Jacobi symmetric eigensolver and a ridge
//!   Cholesky, float64, row-major.
//! * [`rng`]: a counter-based random generator (Philox-4x32-10): every draw
//!   is a pure function of its coordinates, identical on every target.
//! * [`quantile`]: linear-interpolation quantiles with a stated NaN contract.
//!
//! Everything is deterministic: no threads, no clocks, no fused
//! multiply-add, so a result does not depend on how a caller schedules its
//! work. [`rng`] is also pinned across targets (integer arithmetic only);
//! the float routines call `sqrt`, `hypot` and `signum` and are pinned by
//! the bit-identity gate of the crates that use them, not across targets.
//! Nothing here panics on valid input.

pub mod linalg;
pub mod quantile;
pub mod rng;
