use anchor_lang::prelude::*;

use crate::errors::ZnrError;
use crate::events::{DailyWindowReset, PolicyUpdated, VaultFreezeToggled};
use crate::state::VaultPolicy;
use crate::utils::{derive_vault_authority, validate_policy_inputs};

#[derive(Accounts)]
pub struct OwnerManageVault<'info> {
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner @ ZnrError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,
}

/// Updates agent key, spending caps, or destination allowlist.
/// Strictly requires the isolated human `owner` cryptographic signature.
pub fn update_policy_handler(
    ctx: Context<OwnerManageVault>,
    new_agent_signer: Pubkey,
    new_max_per_tx: u64,
    new_daily_cap: u64,
    new_whitelist: Vec<Pubkey>,
) -> Result<()> {
    require!(new_max_per_tx > 0, ZnrError::InvalidLimitConfiguration);
    require!(
        new_daily_cap >= new_max_per_tx,
        ZnrError::InvalidLimitConfiguration
    );
    let policy_key = ctx.accounts.vault_policy.key();
    let vault_authority =
        derive_vault_authority(&policy_key, ctx.accounts.vault_policy.authority_bump);
    validate_policy_inputs(
        ctx.accounts.owner.key(),
        new_agent_signer,
        policy_key,
        vault_authority,
        &new_whitelist,
    )?;

    let policy = &mut ctx.accounts.vault_policy;
    policy.agent_signer = new_agent_signer;
    policy.max_per_tx = new_max_per_tx;
    policy.daily_cap = new_daily_cap;
    policy.whitelist = new_whitelist;

    emit!(PolicyUpdated {
        vault_policy: policy.key(),
        owner: policy.owner,
        agent_signer: policy.agent_signer,
        max_per_tx: policy.max_per_tx,
        daily_cap: policy.daily_cap,
    });

    Ok(())
}

/// Emergency kill-switch to freeze or unfreeze all autonomous agent activity.
/// Strictly requires the isolated human `owner` signature.
pub fn set_freeze_handler(ctx: Context<OwnerManageVault>, is_frozen: bool) -> Result<()> {
    let policy = &mut ctx.accounts.vault_policy;
    policy.is_frozen = is_frozen;

    emit!(VaultFreezeToggled {
        vault_policy: policy.key(),
        owner: policy.owner,
        is_frozen,
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

/// Owner-authorized reset of the 24-hour rolling spending window (`spent_in_window = 0`),
/// restoring immediate autonomous agent budget without artificially inflating `daily_cap`.
pub fn reset_daily_window_handler(ctx: Context<OwnerManageVault>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let policy = &mut ctx.accounts.vault_policy;
    let previous_spent = policy.reset_window(now);

    emit!(DailyWindowReset {
        vault_policy: policy.key(),
        owner: policy.owner,
        previous_spent,
        timestamp: now,
    });

    Ok(())
}


