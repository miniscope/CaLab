//! Kernels of the spatial analyses: the arena grid and frame labels, shifted
//! binned sums, occupancy and rate maps, Gaussian smoothing, connected
//! components, the folds and halves that partition a session, and exact rank
//! counts (`rank`).

pub mod folds;
pub mod grid;
pub mod label;
pub mod rank;
pub mod ratemap;
pub mod smooth;
pub mod sums;
