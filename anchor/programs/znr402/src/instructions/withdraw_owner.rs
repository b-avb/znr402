use anchor_lang::prelude::*;
use anchor_spl::token_interface::{TokenAccount, TokenInterface};

use crate::constants::SEED_VAULT_AUTHORITY;
use crate::errors::ZnrError;
use crate::events::OwnerWithdrawn;
use crate::state::VaultPolicy;
use crate::utils::transfer_from_vault;

#[derive(Accounts)]
pub struct WithdrawOwner<'info> {
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ ZnrError::UnauthorizedOwner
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
        address = vault_policy.vault_token_account @ ZnrError::InvalidVaultTokenAccount
    )]
    pub vault_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        constraint = owner_token_account.mint == vault_policy.token_mint @ ZnrError::MintMismatch,
        constraint = owner_token_account.owner == owner.key() @ ZnrError::DestinationOwnerMismatch
    )]
    pub owner_token_account: InterfaceAccount<'info, TokenAccount>,

    pub token_program: Interface<'info, TokenInterface>,
}

/// Non-custodial owner withdrawal: allows the human owner to withdraw any or all funds anytime.
pub fn handler<'info>(ctx: Context<'_, '_, 'info, 'info, WithdrawOwner<'info>>, amount: u64) -> Result<()> {
    require!(amount > 0, ZnrError::InvalidAmount);

    let now = Clock::get()?.unix_timestamp;
    let policy_key = ctx.accounts.vault_policy.key();
    let authority_bump = ctx.accounts.vault_policy.authority_bump;
    let token_mint_key = ctx.accounts.vault_policy.token_mint;

    transfer_from_vault(
        ctx.accounts.token_program.to_account_info(),
        ctx.accounts.vault_token_account.to_account_info(),
        ctx.accounts.owner_token_account.to_account_info(),
        ctx.accounts.vault_authority.to_account_info(),
        &token_mint_key,
        ctx.remaining_accounts.first(),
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


