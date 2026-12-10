use aiken/interval.{Finite}
use cardano/transaction.{ValidityRange}

/// Extract a finite lower bound in POSIX ms, rejecting `NegativeInfinity`,
/// `PositiveInfinity`, and empty/inverted validity ranges.
pub fn finite_lower_bound(range: ValidityRange) -> Option<Int> {
  if interval.is_empty(range) {
    None
  } else {
    when range.lower_bound.bound_type is {
      Finite(lower) -> Some(lower)
      _ -> None
    }
  }
}

/// Extract a finite upper bound in POSIX ms, rejecting `PositiveInfinity`,
/// `NegativeInfinity`, and empty/inverted validity ranges.
pub fn finite_upper_bound(range: ValidityRange) -> Option<Int> {
  if interval.is_empty(range) {
    None
  } else {
    when range.upper_bound.bound_type is {
      Finite(upper) -> Some(upper)
      _ -> None
    }
  }
}

/// Require the transaction validity interval to end at or before `deadline`.
/// Rejects unbounded `PositiveInfinity` upper bounds and empty ranges.
pub fn must_be_before(range: ValidityRange, deadline: Int) -> Bool {
  when finite_upper_bound(range) is {
    Some(upper) -> upper <= deadline
    None -> False
  }
}

/// Require the transaction validity interval to begin at or after `threshold`.
/// Rejects unbounded `NegativeInfinity` lower bounds and empty ranges.
pub fn must_be_after(range: ValidityRange, threshold: Int) -> Bool {
  when finite_lower_bound(range) is {
    Some(lower) ->
      if range.lower_bound.is_inclusive {
        lower >= threshold
      } else {
        lower + 1 >= threshold
      }
    None -> False
  }
}
