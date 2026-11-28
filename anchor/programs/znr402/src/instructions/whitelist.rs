use anchor_lang::prelude::*;

use crate::constants::SEED_WHITELIST;
use crate::errors::ZnrError;
use crate::events::{WhitelistEntryAdded, WhitelistEntryRemoved};
use crate::state::{VaultPolicy, WhitelistEntry};
use crate::utils::derive_vault_authority;

#[derive(Accounts)]
#[instruction(recipient: Pubkey)]
pub struct AddWhitelistEntry<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ ZnrError::UnauthorizedOwner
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
        mut,
        has_one = owner @ ZnrError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    #[account(
        mut,
        has_one = vault_policy @ ZnrError::WhitelistVaultMismatch,
        close = owner
    )]
    pub whitelist_entry: Account<'info, WhitelistEntry>,
}

/// Adds a recipient to the scalable PDA-based allowlist (`O(1)` lookup, no 16-entry cap).
/// Strictly requires the isolated human `owner` signature.
pub fn add_handler(ctx: Context<AddWhitelistEntry>, recipient: Pubkey) -> Result<()> {
    require!(
        recipient != Pubkey::default(),
        ZnrError::InvalidWhitelistEntry
    );
    let policy_key = ctx.accounts.vault_policy.key();
    let vault_authority =
        derive_vault_authority(&policy_key, ctx.accounts.vault_policy.authority_bump);
    require!(
        recipient != policy_key && recipient != vault_authority,
        ZnrError::SelfTransferNotAllowed
    );

    let now = Clock::get()?.unix_timestamp;
    let entry = &mut ctx.accounts.whitelist_entry;
    entry.vault_policy = policy_key;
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

/// Removes a recipient from the PDA-based allowlist, purges any matching entry from the
/// inline `vault_policy.whitelist` vector (`R1-C2`), and reclaims rent SOL to `owner`.
pub fn remove_handler(ctx: Context<RemoveWhitelistEntry>) -> Result<()> {
    let removed_recipient = ctx.accounts.whitelist_entry.recipient;
    let whitelist_entry_key = ctx.accounts.whitelist_entry.key();
    let policy = &mut ctx.accounts.vault_policy;
    policy.whitelist.retain(|pk| *pk != removed_recipient);

    emit!(WhitelistEntryRemoved {
        vault_policy: policy.key(),
        owner: ctx.accounts.owner.key(),
        recipient: removed_recipient,
        whitelist_entry: whitelist_entry_key,
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

