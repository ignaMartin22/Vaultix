use anchor_lang::prelude::*;

use crate::{errors::VaultixError, state::Order};

/// `shipped_at + claim_window_secs`: the fallback claim deadline when no
/// delivery is reported (07 §3.2). Also the last moment `mark_delivered`
/// is accepted, so the deadline can never pass `fallback + delivery window`.
pub fn claim_fallback(order: &Order) -> Result<i64> {
    order
        .shipped_at
        .checked_add(order.claim_window_secs)
        .ok_or(error!(VaultixError::MathOverflow))
}

/// The claim deadline: `delivered_at + delivery_window_secs` when a delivery
/// was reported, otherwise the fallback (07 §3.2). Shared by `release`
/// (`now > deadline`) and `open_dispute` (`now <= deadline`) so both can
/// never hold in the same second.
pub fn claim_deadline(order: &Order) -> Result<i64> {
    if order.delivered_at > 0 {
        return order
            .delivered_at
            .checked_add(order.delivery_window_secs)
            .ok_or(error!(VaultixError::MathOverflow));
    }
    claim_fallback(order)
}
