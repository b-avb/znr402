use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TokenAccount};

use crate::constants::SEED_VAULT_AUTHORITY;
use crate::errors::AegisError;
use crate::events::QuarantineResolved;
use crate::state::{QuarantineRequest, QuarantineStatus, VaultPolicy};
use crate::utils::transfer_from_vault;

#[derive(Accounts)]
pub struct ResolveQuarantine<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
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
        has_one = vault_policy @ AegisError::QuarantineVaultMismatch
    )]
    pub quarantine_request: Account<'info, QuarantineRequest>,

    /// CHECK: Validated manually via TokenAccount::try_deserialize only when `approve == true`,
    /// allowing `resolve_quarantine(false, ...)` to succeed even if `proposed_recipient` has no ATA.
    #[account(mut)]
    pub destination_token_account: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
}

/// Out-of-Band resolution by the isolated human `owner` key (immune to Self-Approval Bypass).
/// Either approves and releases the quarantined payment, or rejects and optionally freezes the agent.
pub fn handler(
    ctx: Context<ResolveQuarantine>,
    approve: bool,
    freeze_agent_on_reject: bool,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let policy_key = ctx.accounts.vault_policy.key();
    let authority_bump = ctx.accounts.vault_policy.authority_bump;

    let quarantine = &mut ctx.accounts.quarantine_request;
    require!(
        quarantine.status == QuarantineStatus::Pending,
        AegisError::QuarantineAlreadyResolved
    );

    let transfer_amount = quarantine.amount;
    let proposed_recipient = quarantine.proposed_recipient;
    quarantine.resolved_at = now;

    if approve {
        require!(
            !ctx.accounts.vault_policy.is_frozen,
            AegisError::VaultFrozen
        );

        let dest_info = ctx.accounts.destination_token_account.to_account_info();
        require!(
            dest_info.key() != ctx.accounts.vault_token_account.key(),
            AegisError::SelfTransferNotAllowed
        );
        require_keys_eq!(
            *dest_info.owner,
            token::ID,
            AegisError::InvalidTokenAccountOwner
        );
        {
            let dest_data = dest_info.try_borrow_data()?;
            let mut dest_slice: &[u8] = &dest_data;
            let dest_token = TokenAccount::try_deserialize(&mut dest_slice)
                .map_err(|_| error!(AegisError::InvalidTokenAccount))?;
            require!(
                dest_token.mint == ctx.accounts.vault_policy.token_mint,
                AegisError::MintMismatch
            );
            require!(
                dest_token.owner == proposed_recipient,
                AegisError::DestinationOwnerMismatch
            );
        }

        quarantine.status = QuarantineStatus::Approved;

        ctx.accounts.vault_policy.total_settled = ctx
            .accounts
            .vault_policy
            .total_settled
            .checked_add(transfer_amount)
            .ok_or(AegisError::MathOverflow)?;

        transfer_from_vault(
            ctx.accounts.token_program.to_account_info(),
            ctx.accounts.vault_token_account.to_account_info(),
            ctx.accounts.destination_token_account.to_account_info(),
            ctx.accounts.vault_authority.to_account_info(),
            &policy_key,
            authority_bump,
            transfer_amount,
        )?;
    } else {
        quarantine.status = QuarantineStatus::Rejected;
        if freeze_agent_on_reject {
            ctx.accounts.vault_policy.is_frozen = true;
        }
    }

    emit!(QuarantineResolved {
        vault_policy: policy_key,
        quarantine_request: quarantine.key(),
        approved: approve,
        vault_frozen: ctx.accounts.vault_policy.is_frozen,
        timestamp: now,
    });

    Ok(())
}

