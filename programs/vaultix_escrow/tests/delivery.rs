mod common;

use anchor_lang::prelude::Pubkey;
use common::{
    assert_program_error, confirm_receipt_ix, mark_delivered_ix, mark_shipped_ix, open_dispute_ix,
    pay_ix, release_ix, Protocol, TestEnv, TxResult, ONE_USDC, START_TS,
};
use solana_keypair::Keypair;
use solana_signer::Signer;
use vaultix_escrow::{errors::VaultixError, state::OrderStatus};

const AMOUNT: u64 = 100 * ONE_USDC;
const DAY: i64 = 86_400;
/// Default `claim_window_secs` (10 days) — the fallback deadline.
const CLAIM_WINDOW: i64 = 864_000;
/// Default `delivery_window_secs` (3 days).
const DELIVERY_WINDOW: i64 = 259_200;

struct Setup {
    env: TestEnv,
    protocol: Protocol,
    seller: Keypair,
    seller_token: Pubkey,
    order: Pubkey,
    buyer: Keypair,
    buyer_token: Pubkey,
}

/// An order created, paid, but not yet shipped.
fn paid() -> Setup {
    let mut env = TestEnv::new();
    let protocol = env.init_protocol();
    let seller = env.funded_keypair();
    let seller_token = env.create_ata(&protocol.mint, &seller.pubkey());
    let order = env.create_order(&protocol, &seller, 1, AMOUNT);
    let (buyer, buyer_token) = env.funded_user(&protocol, AMOUNT * 2);
    let ix = pay_ix(order, protocol.mint, buyer.pubkey(), buyer_token);
    env.send(&[ix], &[&buyer]).unwrap();
    Setup {
        env,
        protocol,
        seller,
        seller_token,
        order,
        buyer,
        buyer_token,
    }
}

/// An order paid and shipped at `START_TS`.
fn shipped() -> Setup {
    let mut s = paid();
    let ix = mark_shipped_ix(s.order, s.seller.pubkey(), None);
    let seller = s.seller.insecure_clone();
    s.env.send(&[ix], &[&seller]).unwrap();
    s
}

// TxResult is LiteSVM's own result type; boxing it would only add noise in tests.
#[allow(clippy::result_large_err)]
fn mark(s: &mut Setup, signer: &Keypair) -> TxResult {
    let ix = mark_delivered_ix(s.order, signer.pubkey());
    s.env.send(&[ix], &[signer])
}

#[allow(clippy::result_large_err)]
fn release(s: &mut Setup) -> TxResult {
    let ix = release_ix(
        s.order,
        s.protocol.mint,
        s.seller_token,
        s.protocol.treasury,
    );
    // Permissionless: only the fee payer signs.
    s.env.send(&[ix], &[])
}

#[allow(clippy::result_large_err)]
fn dispute(s: &mut Setup) -> TxResult {
    let buyer = s.buyer.insecure_clone();
    let ix = open_dispute_ix(s.order, s.protocol.mint, buyer.pubkey(), s.buyer_token);
    s.env.send(&[ix], &[&buyer])
}

/// Overwrites the deadline fields of a shipped order, so the §3.2 examples
/// can be replayed without rebuilding a full lifecycle per case.
fn patch_deadlines(s: &mut Setup, shipped_at: i64, claim: i64, delivery: i64, delivered_at: i64) {
    let mut order = s.env.read_order(&s.order);
    order.shipped_at = shipped_at;
    order.claim_window_secs = claim;
    order.delivery_window_secs = delivery;
    order.delivered_at = delivered_at;
    s.env.write_order(&s.order, &order);
}

/// At `deadline` release still fails (`now > deadline` required); at
/// `deadline + 1` it pays the seller.
fn assert_release_at_deadline(s: &mut Setup, deadline: i64) {
    s.env.set_time(deadline);
    let res = release(s);
    assert_program_error(&res, VaultixError::DeadlineNotReached);

    s.env.set_time(deadline + 1);
    release(s).unwrap();
    assert_eq!(s.env.read_order(&s.order).status, OrderStatus::Released);
}

// ---------- mark_delivered ----------

#[test]
fn oracle_marks_delivery_and_status_stays_shipped() {
    let mut s = shipped();
    let oracle = s.protocol.oracle.insecure_clone();
    mark(&mut s, &oracle).unwrap();

    let order = s.env.read_order(&s.order);
    assert_eq!(order.delivered_at, s.env.now());
    assert_eq!(order.status, OrderStatus::Shipped);
}

#[test]
fn only_the_oracle_can_mark_delivered() {
    let mut s = shipped();
    for signer in [
        s.seller.insecure_clone(),
        s.buyer.insecure_clone(),
        s.protocol.admin.insecure_clone(),
        s.protocol.arbiter.insecure_clone(),
    ] {
        let res = mark(&mut s, &signer);
        assert_program_error(&res, VaultixError::NotDeliveryOracle);
    }
    let intruder = s.env.funded_keypair();
    let res = mark(&mut s, &intruder);
    assert_program_error(&res, VaultixError::NotDeliveryOracle);
    assert_eq!(s.env.read_order(&s.order).delivered_at, 0);
}

#[test]
fn mark_delivered_only_in_shipped() {
    // Paid but never shipped.
    let mut s = paid();
    let oracle = s.protocol.oracle.insecure_clone();
    let res = mark(&mut s, &oracle);
    assert_program_error(&res, VaultixError::InvalidStatus);

    // Already released.
    let mut s = shipped();
    let buyer = s.buyer.insecure_clone();
    let ix = confirm_receipt_ix(
        s.order,
        s.protocol.mint,
        buyer.pubkey(),
        s.seller_token,
        s.protocol.treasury,
    );
    s.env.send(&[ix], &[&buyer]).unwrap();
    let oracle = s.protocol.oracle.insecure_clone();
    let res = mark(&mut s, &oracle);
    assert_program_error(&res, VaultixError::InvalidStatus);
}

#[test]
fn mark_delivered_runs_only_once() {
    let mut s = shipped();
    let oracle = s.protocol.oracle.insecure_clone();
    mark(&mut s, &oracle).unwrap();

    let res = mark(&mut s, &oracle);
    assert_program_error(&res, VaultixError::InvalidStatus);
    assert_eq!(s.env.read_order(&s.order).delivered_at, START_TS);
}

#[test]
fn mark_delivered_fails_after_the_fallback_deadline() {
    let mut s = shipped();
    s.env.set_time(START_TS + CLAIM_WINDOW + 1);
    let oracle = s.protocol.oracle.insecure_clone();
    let res = mark(&mut s, &oracle);
    assert_program_error(&res, VaultixError::ClaimWindowClosed);
}

#[test]
fn mark_delivered_works_at_the_last_fallback_second() {
    let mut s = shipped();
    s.env.set_time(START_TS + CLAIM_WINDOW);
    let oracle = s.protocol.oracle.insecure_clone();
    mark(&mut s, &oracle).unwrap();
    assert_eq!(
        s.env.read_order(&s.order).delivered_at,
        START_TS + CLAIM_WINDOW
    );
}

// ---------- one shared deadline (07 §3.2) ----------

#[test]
fn release_uses_the_delivery_deadline_when_marked() {
    // Delivered at START_TS → deadline START + 3 d (earlier than the 10 d
    // fallback): the seller gets paid sooner.
    let mut s = shipped();
    let oracle = s.protocol.oracle.insecure_clone();
    mark(&mut s, &oracle).unwrap();
    assert_release_at_deadline(&mut s, START_TS + DELIVERY_WINDOW);
}

#[test]
fn a_late_delivery_extends_the_deadline_past_the_fallback() {
    // Delivered on day 6 → deadline day 9: the buyer keeps 3 full days after
    // a delivery that lands near the fallback.
    let mut s = shipped();
    s.env.set_time(START_TS + 6 * DAY);
    let oracle = s.protocol.oracle.insecure_clone();
    mark(&mut s, &oracle).unwrap();

    // Physical values (7 d fallback, 3 d delivery) make the extension visible:
    // delivered day 6 → deadline day 9, past the day-7 fallback.
    patch_deadlines(&mut s, START_TS, 7 * DAY, 3 * DAY, START_TS + 6 * DAY);

    // At the fallback (day 7) release must NOT yet pay out — the reported
    // delivery pushed the deadline to day 9.
    s.env.set_time(START_TS + 7 * DAY + 1);
    let res = release(&mut s);
    assert_program_error(&res, VaultixError::DeadlineNotReached);

    assert_release_at_deadline(&mut s, START_TS + 9 * DAY);
}

#[test]
fn open_dispute_uses_the_delivery_deadline_when_marked() {
    // Physical order, delivered on day 6 → deadline day 9. Under the old
    // rule the claim window was already closed on day 8.
    let mut s = shipped();
    patch_deadlines(&mut s, START_TS, 7 * DAY, 3 * DAY, START_TS + 6 * DAY);
    s.env.set_time(START_TS + 8 * DAY);
    dispute(&mut s).unwrap();
    assert_eq!(s.env.read_order(&s.order).status, OrderStatus::Disputed);
}

#[test]
fn release_and_dispute_never_hold_in_the_same_second() {
    // At exactly `deadline`: release fails, dispute succeeds.
    let mut s = shipped();
    let oracle = s.protocol.oracle.insecure_clone();
    mark(&mut s, &oracle).unwrap();
    let deadline = START_TS + DELIVERY_WINDOW;
    s.env.set_time(deadline);
    let res = release(&mut s);
    assert_program_error(&res, VaultixError::DeadlineNotReached);
    dispute(&mut s).unwrap();

    // At `deadline + 1`: dispute fails, release would succeed (final state
    // already reached in the first setup — so use a fresh order).
    let mut s = shipped();
    let oracle = s.protocol.oracle.insecure_clone();
    mark(&mut s, &oracle).unwrap();
    s.env.set_time(deadline + 1);
    let res = dispute(&mut s);
    assert_program_error(&res, VaultixError::ClaimWindowClosed);
    release(&mut s).unwrap();
    assert_eq!(s.env.read_order(&s.order).status, OrderStatus::Released);
}

// ---------- 07 §3.2 examples ----------

#[test]
fn spec_07_examples_physical_product() {
    // Fallback = shipped_at + 7 d; delivery window = 3 d.
    // Day 1 arrival → day 4 deadline (seller paid 3 days earlier).
    let mut s = shipped();
    patch_deadlines(&mut s, START_TS, 7 * DAY, 3 * DAY, START_TS + DAY);
    assert_release_at_deadline(&mut s, START_TS + 4 * DAY);

    // Day 6 arrival → day 9 deadline (buyer keeps 3 days to inspect).
    let mut s = shipped();
    patch_deadlines(&mut s, START_TS, 7 * DAY, 3 * DAY, START_TS + 6 * DAY);
    assert_release_at_deadline(&mut s, START_TS + 9 * DAY);

    // Never reported → day 7 fallback, same as before.
    let mut s = shipped();
    patch_deadlines(&mut s, START_TS, 7 * DAY, 3 * DAY, 0);
    assert_release_at_deadline(&mut s, START_TS + 7 * DAY);
}

#[test]
fn spec_07_examples_cs2_skin() {
    // Fallback = shipped_at + 10 d; delivery window = 8 d.
    // Detected day 2 → day 10 deadline.
    let mut s = shipped();
    patch_deadlines(&mut s, START_TS, 10 * DAY, 8 * DAY, START_TS + 2 * DAY);
    assert_release_at_deadline(&mut s, START_TS + 10 * DAY);

    // Detected day 5 (late acceptance) → day 13, now covered past the
    // Trade Protection end.
    let mut s = shipped();
    patch_deadlines(&mut s, START_TS, 10 * DAY, 8 * DAY, START_TS + 5 * DAY);
    assert_release_at_deadline(&mut s, START_TS + 13 * DAY);

    // Never detected → day 10 fallback.
    let mut s = shipped();
    patch_deadlines(&mut s, START_TS, 10 * DAY, 8 * DAY, 0);
    assert_release_at_deadline(&mut s, START_TS + 10 * DAY);
}
