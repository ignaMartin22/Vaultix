pub const MAX_FEE_BPS: u16 = 500; // 5%
pub const MAX_DISPUTE_DEPOSIT_BPS: u16 = 2_000; // 20%
pub const BPS_DENOMINATOR: u64 = 10_000;
/// Per-order ship deadline may shrink to 1 day but never grow past Config (07 §3.4).
pub const MIN_SHIP_DEADLINE_SECS: i64 = 86_400;
/// Buyer-facing windows can extend past Config up to 30 days (07 §3.4).
pub const MAX_CLAIM_WINDOW_SECS: i64 = 2_592_000;
pub const CONFIG_SEED: &[u8] = b"config";
pub const ORDER_SEED: &[u8] = b"order";
