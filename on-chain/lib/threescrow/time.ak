use aiken/interval.{Finite}
use cardano/transaction.{ValidityRange}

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

/// Require a non-empty interval with both finite bounds spanning at most `max_window_ms`.
/// Anchors on-chain timestamps against unbounded future locks and timeout deadlocks.
pub fn bounded_upper_bound(
  range: ValidityRange,
  max_window_ms: Int,
) -> Option<Int> {
  if max_window_ms < 0 || interval.is_empty(range) {
    None
  } else {
    when (range.lower_bound.bound_type, range.upper_bound.bound_type) is {
      (Finite(lower), Finite(upper)) ->
        if upper >= lower && upper - lower <= max_window_ms {
          Some(upper)
        } else {
          None
        }
      _ -> None
    }
  }
}

pub fn must_be_before(range: ValidityRange, deadline: Int) -> Bool {
  when finite_upper_bound(range) is {
    Some(upper) -> upper <= deadline
    None -> False
  }
}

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
