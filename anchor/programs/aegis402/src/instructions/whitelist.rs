use anchor_lang::prelude::*;

use crate::constants::SEED_WHITELIST;
use crate::errors::AegisError;
use crate::events::{WhitelistEntryAdded, WhitelistEntryRemoved};
use crate::state::{VaultPolicy, WhitelistEntry};

#[derive(Accounts)]
#[instruction(recipient: Pubkey)]
pub struct AddWhitelistEntry<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ AegisError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    #[account(
        init,
        payer = owner,
        space = WhitelistEntry::SPACE,
        seeds = [SEED_WHITELIST, vault_policy.key().as_ref(), recipient.as_ref()],
        bump
    )]
    pub whitelist_entry: Account<'info, WhitelistEntry>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RemoveWhitelistEntry<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ AegisError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    #[account(
        mut,
        has_one = vault_policy @ AegisError::WhitelistVaultMismatch,
        close = owner
    )]
    pub whitelist_entry: Account<'info, WhitelistEntry>,
}

/// Adds a recipient to the scalable PDA-based allowlist (`O(1)` lookup, no 16-entry cap).
/// Strictly requires the isolated human `owner` signature.
pub fn add_handler(ctx: Context<AddWhitelistEntry>, recipient: Pubkey) -> Result<()> {
    require!(
        recipient != Pubkey::default(),
        AegisError::InvalidWhitelistEntry
    );

    let now = Clock::get()?.unix_timestamp;
    let entry = &mut ctx.accounts.whitelist_entry;
    entry.vault_policy = ctx.accounts.vault_policy.key();
    entry.recipient = recipient;
    entry.added_at = now;
    entry.bump = ctx.bumps.whitelist_entry;

    emit!(WhitelistEntryAdded {
        vault_policy: entry.vault_policy,
        owner: ctx.accounts.owner.key(),
        recipient,
        whitelist_entry: entry.key(),
        timestamp: now,
    });

    Ok(())
}

/// Removes a recipient from the PDA-based allowlist and reclaims its rent SOL to `owner`.
pub fn remove_handler(ctx: Context<RemoveWhitelistEntry>) -> Result<()> {
    let entry = &ctx.accounts.whitelist_entry;

    emit!(WhitelistEntryRemoved {
        vault_policy: entry.vault_policy,
        owner: ctx.accounts.owner.key(),
        recipient: entry.recipient,
        whitelist_entry: entry.key(),
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

