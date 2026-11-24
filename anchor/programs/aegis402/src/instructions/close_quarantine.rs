use anchor_lang::prelude::*;

use crate::errors::AegisError;
use crate::events::QuarantineClosed;
use crate::state::{QuarantineRequest, QuarantineStatus, VaultPolicy};

#[derive(Accounts)]
pub struct CloseQuarantine<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ AegisError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    #[account(
        mut,
        has_one = vault_policy @ AegisError::QuarantineVaultMismatch,
        constraint = quarantine_request.status != QuarantineStatus::Pending @ AegisError::QuarantineNotResolved,
        close = owner
    )]
    pub quarantine_request: Account<'info, QuarantineRequest>,
}

/// Closes a resolved (`Approved` or `Rejected`) `QuarantineRequest` PDA and reclaims its rent SOL to `owner`.
pub fn handler(ctx: Context<CloseQuarantine>) -> Result<()> {
    let quarantine = &ctx.accounts.quarantine_request;

    emit!(QuarantineClosed {
        vault_policy: ctx.accounts.vault_policy.key(),
        owner: ctx.accounts.owner.key(),
        quarantine_request: quarantine.key(),
        request_id: quarantine.request_id,
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}

