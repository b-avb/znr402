use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Allocate, Assign, Transfer as SystemTransfer};

use crate::constants::SEED_WHITELIST;
use crate::errors::ZnrError;
use crate::events::{WhitelistCapUpdated, WhitelistEntryAdded, WhitelistEntryRemoved};
use crate::state::{VaultPolicy, WhitelistEntry};
use crate::utils::{close_program_pda, derive_vault_authority};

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
#[instruction(recipient: Pubkey)]
pub struct UpsertWhitelistCap<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner @ ZnrError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    /// CHECK: Canonical PDA verified by seeds; initialized if empty, reallocated if legacy 81B v1,
    /// or updated in-place if 89B v2.
    #[account(
        mut,
        seeds = [SEED_WHITELIST, vault_policy.key().as_ref(), recipient.as_ref()],
        bump
    )]
    pub whitelist_entry: UncheckedAccount<'info>,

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

    /// CHECK: Validated in handler via `WhitelistEntry::decode_account_info` (supports both 81B v1 and 89B v2),
    /// canonical PDA verification, and `vault_policy` match before closing to `owner`.
    #[account(mut)]
    pub whitelist_entry: UncheckedAccount<'info>,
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
    entry.max_per_tx = 0;

    emit!(WhitelistEntryAdded {
        vault_policy: entry.vault_policy,
        owner: ctx.accounts.owner.key(),
        recipient,
        whitelist_entry: entry.key(),
        timestamp: now,
    });

    Ok(())
}

/// Creates or updates a `WhitelistEntry` PDA with a granular per-merchant `max_per_tx` ceiling.
/// - `max_per_tx == 0`: inherits `vault_policy.max_per_tx`.
/// - `0 < max_per_tx <= vault_policy.max_per_tx`: clamps single payments to this merchant at `max_per_tx`,
///   and automatically purges `recipient` from inline `vault_policy.whitelist` so `agent_signer` cannot
///   omit `whitelist_entry` (`None`) to bypass the merchant cap.
pub fn upsert_cap_handler(
    ctx: Context<UpsertWhitelistCap>,
    recipient: Pubkey,
    max_per_tx: u64,
) -> Result<()> {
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
    require!(
        max_per_tx <= ctx.accounts.vault_policy.max_per_tx,
        ZnrError::InvalidLimitConfiguration
    );

    let entry_info = ctx.accounts.whitelist_entry.to_account_info();
    require_keys_neq!(
        ctx.accounts.owner.key(),
        entry_info.key(),
        ZnrError::SelfTransferNotAllowed
    );

    let bump = ctx.bumps.whitelist_entry;
    let now = Clock::get()?.unix_timestamp;
    let rent_lamports = Rent::get()?.minimum_balance(WhitelistEntry::SPACE).max(1);

    let added_at = if entry_info.owner == &anchor_lang::solana_program::system_program::ID
        && entry_info.data_is_empty()
    {
        let current_lamports = entry_info.lamports();
        if current_lamports < rent_lamports {
            let missing = rent_lamports.saturating_sub(current_lamports);
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    SystemTransfer {
                        from: ctx.accounts.owner.to_account_info(),
                        to: entry_info.clone(),
                    },
                ),
                missing,
            )?;
        }

        let entry_seeds: &[&[u8]] = &[
            SEED_WHITELIST,
            policy_key.as_ref(),
            recipient.as_ref(),
            &[bump],
        ];
        let signer_seeds = &[entry_seeds];

        system_program::allocate(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                Allocate {
                    account_to_allocate: entry_info.clone(),
                },
                signer_seeds,
            ),
            WhitelistEntry::SPACE as u64,
        )?;
        system_program::assign(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                Assign {
                    account_to_assign: entry_info.clone(),
                },
                signer_seeds,
            ),
            &crate::ID,
        )?;
        now
    } else if entry_info.owner == &crate::ID {
        let existing = WhitelistEntry::decode_account_info(&entry_info)?;
        require_keys_eq!(
            existing.vault_policy,
            policy_key,
            ZnrError::WhitelistVaultMismatch
        );
        require_keys_eq!(
            existing.recipient,
            recipient,
            ZnrError::InvalidWhitelistAccount
        );

        if entry_info.data_len() < WhitelistEntry::SPACE {
            let current_lamports = entry_info.lamports();
            if current_lamports < rent_lamports {
                let missing = rent_lamports.saturating_sub(current_lamports);
                system_program::transfer(
                    CpiContext::new(
                        ctx.accounts.system_program.to_account_info(),
                        SystemTransfer {
                            from: ctx.accounts.owner.to_account_info(),
                            to: entry_info.clone(),
                        },
                    ),
                    missing,
                )?;
            }
            entry_info.realloc(WhitelistEntry::SPACE, false)?;
        }
        existing.added_at
    } else {
        return Err(error!(ZnrError::InvalidWhitelistAccount));
    };

    let updated_entry = WhitelistEntry {
        vault_policy: policy_key,
        recipient,
        added_at,
        bump,
        max_per_tx,
    };
    {
        let mut data = entry_info.try_borrow_mut_data()?;
        let mut writer: &mut [u8] = &mut data;
        updated_entry.try_serialize(&mut writer)?;
    }

    if max_per_tx > 0 {
        ctx.accounts
            .vault_policy
            .whitelist
            .retain(|pk| *pk != recipient);
    }

    emit!(WhitelistCapUpdated {
        vault_policy: policy_key,
        owner: ctx.accounts.owner.key(),
        recipient,
        whitelist_entry: entry_info.key(),
        max_per_tx,
        timestamp: now,
    });

    Ok(())
}

/// Removes a recipient from the PDA-based allowlist (both legacy 81B v1 and 89B v2),
/// purges any matching entry from the inline `vault_policy.whitelist` vector (`R1-C2`),
/// and reclaims rent SOL to `owner`.
pub fn remove_handler(ctx: Context<RemoveWhitelistEntry>) -> Result<()> {
    let policy_key = ctx.accounts.vault_policy.key();
    let entry_info = ctx.accounts.whitelist_entry.to_account_info();
    let decoded = WhitelistEntry::decode_account_info(&entry_info)?;
    require_keys_eq!(
        decoded.vault_policy,
        policy_key,
        ZnrError::WhitelistVaultMismatch
    );
    let expected_pda = Pubkey::create_program_address(
        &[
            SEED_WHITELIST,
            policy_key.as_ref(),
            decoded.recipient.as_ref(),
            &[decoded.bump],
        ],
        &crate::ID,
    )
    .map_err(|_| error!(ZnrError::InvalidWhitelistAccount))?;
    require_keys_eq!(
        entry_info.key(),
        expected_pda,
        ZnrError::InvalidWhitelistAccount
    );

    let removed_recipient = decoded.recipient;
    let whitelist_entry_key = entry_info.key();
    ctx.accounts
        .vault_policy
        .whitelist
        .retain(|pk| *pk != removed_recipient);

    close_program_pda(&entry_info, &ctx.accounts.owner.to_account_info())?;

    emit!(WhitelistEntryRemoved {
        vault_policy: policy_key,
        owner: ctx.accounts.owner.key(),
        recipient: removed_recipient,
        whitelist_entry: whitelist_entry_key,
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}


