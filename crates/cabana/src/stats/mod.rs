//! Statistics of a null test: p-values from counts ([`pvalue`]) and
//! corrections across a family of tests ([`correction`]).

pub mod correction;
pub mod pvalue;

pub use correction::{benjamini_hochberg, bonferroni};
pub use pvalue::{p_value, NullCounts, Tail};
