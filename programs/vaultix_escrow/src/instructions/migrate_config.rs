use anchor_lang::{prelude::*, system_program, Discriminator};

use crate::{constants::CONFIG_SEED, errors::VaultixError, events::ConfigUpdated, state::Config};

/// Byte length of a pre-v2 Config account: 8-byte discriminator + the layout
/// before `delivery_oracle`/`delivery_window_secs` were appended (07 §3.6).
const OLD_CONFIG_ACCOUNT_LEN: usize = 8 + 4 * 32 + 2 + 2 + 3 * 8 + 1;

/// One-time admin migration: reallocs a pre-v2 Config to the new size and
/// fills `delivery_oracle` + `delivery_window_secs`. Runs once — an account
/// that is already the new length is rejected.
#[derive(Accounts)]
pub struct MigrateConfig<'info> {
    /// Pays any additional rent the realloc needs.
    #[account(mut)]
    pub admin: Signer<'info>,

    /// CHECK: the config PDA (seeds verified). Its data may still hold the
    /// pre-v2 layout, so it is decoded field-by-field below instead of via
    /// `Account<Config>` deserialization.
    #[account(mut, seeds = [CONFIG_SEED], bump, owner = crate::ID)]
    pub config: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handle_migrate_config(
    ctx: Context<MigrateConfig>,
    delivery_oracle: Pubkey,
    delivery_window_secs: i64,
) -> Result<()> {
    let config_info = &ctx.accounts.config;
    require!(
        config_info.data_len() == OLD_CONFIG_ACCOUNT_LEN,
        VaultixError::InvalidStatus
    );
    require!(delivery_window_secs > 0, VaultixError::InvalidDeadline);

    // Decode the pre-v2 layout field-by-field, after checking it really is a
    // Config account (same discriminator `Account<Config>` would require).
    let config = {
        let data = config_info.try_borrow_data()?;
        require!(
            data[..8] == *Config::DISCRIMINATOR,
            anchor_lang::error::ErrorCode::AccountDiscriminatorMismatch
        );
        let body = &data[8..];
        let pk = |i: usize| Pubkey::new_from_array(body[i..i + 32].try_into().unwrap());
        let i64_at = |i: usize| i64::from_le_bytes(body[i..i + 8].try_into().unwrap());
        Config {
            admin: pk(0),
            arbiter: pk(32),
            treasury: pk(64),
            allowed_mint: pk(96),
            fee_bps: u16::from_le_bytes(body[128..130].try_into().unwrap()),
            dispute_deposit_bps: u16::from_le_bytes(body[130..132].try_into().unwrap()),
            ship_deadline_secs: i64_at(132),
            claim_window_secs: i64_at(140),
            max_order_amount: u64::from_le_bytes(body[148..156].try_into().unwrap()),
            bump: body[156],
            delivery_oracle,
            delivery_window_secs,
        }
    };
    require_keys_eq!(
        config.admin,
        ctx.accounts.admin.key(),
        VaultixError::NotAdmin
    );

    let new_len = 8 + Config::INIT_SPACE;
    let top_up = Rent::get()?
        .minimum_balance(new_len)
        .saturating_sub(config_info.lamports());
    if top_up > 0 {
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                system_program::Transfer {
                    from: ctx.accounts.admin.to_account_info(),
                    to: config_info.to_account_info(),
                },
            ),
            top_up,
        )?;
    }
    config_info.resize(new_len)?;

    let mut data = config_info.try_borrow_mut_data()?;
    let mut writer: &mut [u8] = &mut data[..];
    config.try_serialize(&mut writer)?;

    emit!(ConfigUpdated {
        config: config_info.key(),
        timestamp: Clock::get()?.unix_timestamp,
    });
    Ok(())
}
