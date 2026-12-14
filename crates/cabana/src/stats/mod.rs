//! Statistics of a null test: p-values from counts ([`pvalue`]) and
//! corrections across a family of tests ([`correction`], [`max_stat`]); the Wilcoxon
//! signed-rank test of paired differences ([`wilcoxon`]).

pub mod correction;
pub mod max_stat;
pub mod pvalue;
pub mod wilcoxon;

pub use correction::{benjamini_hochberg, bonferroni};
pub use max_stat::max_stat_p;
pub use pvalue::{p_value, NullCounts, Tail};
