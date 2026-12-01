//! Statistics of a null test: p-values from counts ([`pvalue`]) and
//! corrections across a family of tests ([`correction`]); the Wilcoxon
//! signed-rank test of paired differences ([`wilcoxon`]).

pub mod correction;
pub mod pvalue;
pub mod wilcoxon;

pub use correction::{benjamini_hochberg, bonferroni, min_p, ShapeError};
pub use pvalue::{p_value, NullCounts, Tail};
