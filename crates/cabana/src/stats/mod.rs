//! Statistics of a null test: p-values from counts ([`pvalue`]), the null's mean and
//! standard deviation ([`moments`]) and corrections across a family of tests
//! ([`correction`], [`max_stat`]); the Wilcoxon signed-rank test of paired differences
//! ([`wilcoxon`]).

pub mod correction;
pub mod max_stat;
pub mod moments;
pub mod pvalue;
pub mod wilcoxon;

pub use correction::{benjamini_hochberg, bonferroni};
pub use max_stat::max_stat_p;
pub use moments::NullMoments;
pub use pvalue::{p_value, NullCounts, Tail};
