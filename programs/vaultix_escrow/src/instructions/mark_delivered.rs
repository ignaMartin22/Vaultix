use anchor_lang::prelude::*;

use crate::{
    constants::{CONFIG_SEED, ORDER_SEED},
    errors::VaultixError,
    events::OrderDelivered,
    instructions::shared::deadline::claim_fallback,
    state::{Config, Order, OrderStatus},
};

/// The backend delivery oracle records that the product arrived (07 §3.3).
/// It can only write `delivered_at` — never the status, never the funds.
/// The timestamp comes from the program clock, not an argument, so a
/// compromised key cannot backdate the delivery.
#[derive(Accounts)]
pub struct MarkDelivered<'info> {
    #[account(address = config.delivery_oracle @ VaultixError::NotDeliveryOracle)]
    pub oracle: Signer<'info>,

    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    #[account(
        mut,
        seeds = [ORDER_SEED, order.seller.as_ref(), &order.order_id.to_le_bytes()],
        bump = order.bump,
    )]
    pub order: Account<'info, Order>,
}

pub fn handle_mark_delivered(ctx: Context<MarkDelivered>) -> Result<()> {
    let order = &mut ctx.accounts.order;
    require!(
        order.status == OrderStatus::Shipped,
        VaultixError::InvalidStatus
    );
    // One mark only: after that the delivery window already started.
    require!(order.delivered_at == 0, VaultixError::InvalidStatus);

    let now = Clock::get()?.unix_timestamp;
    let fallback = claim_fallback(order)?;
    require!(now <= fallback, VaultixError::ClaimWindowClosed);

    order.delivered_at = now;

    emit!(OrderDelivered {
        order: order.key(),
        delivered_at: now,
        timestamp: now,
    });
    Ok(())
}
