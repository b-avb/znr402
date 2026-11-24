use anchor_lang::prelude::*;
use anchor_spl::token::{Token, TokenAccount};

use crate::constants::SEED_VAULT_AUTHORITY;
use crate::errors::AegisError;
use crate::events::OwnerWithdrawn;
use crate::state::VaultPolicy;
use crate::utils::transfer_from_vault;

#[derive(Accounts)]
pub struct WithdrawOwner<'info> {
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ AegisError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    /// CHECK: Off-curve PDA verified by seeds.
    #[account(
        seeds = [SEED_VAULT_AUTHORITY, vault_policy.key().as_ref()],
        bump = vault_policy.authority_bump
    )]
    pub vault_authority: UncheckedAccount<'info>,

    #[account(
        mut,
        address = vault_policy.vault_token_account @ AegisError::InvalidVaultTokenAccount
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = owner_token_account.mint == vault_policy.token_mint @ AegisError::MintMismatch,
        constraint = owner_token_account.owner == owner.key() @ AegisError::DestinationOwnerMismatch
    )]
    pub owner_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

/// Non-custodial owner withdrawal: allows the human owner to withdraw any or all funds anytime.
pub fn handler(ctx: Context<WithdrawOwner>, amount: u64) -> Result<()> {
    require!(amount > 0, AegisError::InvalidAmount);

    let now = Clock::get()?.unix_timestamp;
    let policy_key = ctx.accounts.vault_policy.key();
    let authority_bump = ctx.accounts.vault_policy.authority_bump;

    transfer_from_vault(
        ctx.accounts.token_program.to_account_info(),
        ctx.accounts.vault_token_account.to_account_info(),
        ctx.accounts.owner_token_account.to_account_info(),
        ctx.accounts.vault_authority.to_account_info(),
        &policy_key,
        authority_bump,
        amount,
    )?;

    emit!(OwnerWithdrawn {
        vault_policy: policy_key,
        owner: ctx.accounts.owner.key(),
        owner_token_account: ctx.accounts.owner_token_account.key(),
        amount,
        timestamp: now,
    });

    Ok(())
}

