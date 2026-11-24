use anchor_lang::prelude::*;

use crate::constants::{MAX_REASON_LEN, SEED_QUARANTINE};
use crate::errors::AegisError;
use crate::events::TransferQuarantined;
use crate::state::{QuarantineRequest, QuarantineStatus, VaultPolicy};

#[derive(Accounts)]
#[instruction(request_id: u64)]
pub struct CreateQuarantineRequest<'info> {
    #[account(mut)]
    pub agent_signer: Signer<'info>,

    #[account(mut)]
    pub vault_policy: Account<'info, VaultPolicy>,

    /// CHECK: Proposed recipient recorded for out-of-band owner inspection.
    pub proposed_recipient: UncheckedAccount<'info>,

    #[account(
        init,
        payer = agent_signer,
        space = QuarantineRequest::SPACE,
        seeds = [SEED_QUARANTINE, vault_policy.key().as_ref(), &request_id.to_le_bytes()],
        bump
    )]
    pub quarantine_request: Account<'info, QuarantineRequest>,

    pub system_program: Program<'info, System>,
}

/// Places an out-of-policy or unwhitelisted transfer into an on-chain Quarantine PDA
/// WITHOUT moving any funds, triggering Out-of-Band human cryptographic review.
pub fn handler(
    ctx: Context<CreateQuarantineRequest>,
    request_id: u64,
    amount: u64,
    invoice_hash: [u8; 32],
    reason: String,
) -> Result<()> {
    require!(amount > 0, AegisError::InvalidAmount);
    require!(reason.len() <= MAX_REASON_LEN, AegisError::ReasonTooLong);

    let now = Clock::get()?.unix_timestamp;
    let policy = &mut ctx.accounts.vault_policy;
    require!(!policy.is_frozen, AegisError::VaultFrozen);
    require!(
        ctx.accounts.agent_signer.key() == policy.agent_signer,
        AegisError::UnauthorizedAgent
    );

    let expected_request_id = policy
        .quarantine_count
        .checked_add(1)
        .ok_or(AegisError::MathOverflow)?;
    require!(
        request_id == expected_request_id,
        AegisError::InvalidQuarantineRequestId
    );
    policy.quarantine_count = expected_request_id;

    let quarantine = &mut ctx.accounts.quarantine_request;
    quarantine.vault_policy = policy.key();
    quarantine.request_id = request_id;
    quarantine.proposed_recipient = ctx.accounts.proposed_recipient.key();
    quarantine.amount = amount;
    quarantine.invoice_hash = invoice_hash;
    quarantine.reason = reason.clone();
    quarantine.status = QuarantineStatus::Pending;
    quarantine.created_at = now;
    quarantine.resolved_at = 0;
    quarantine.bump = ctx.bumps.quarantine_request;

    emit!(TransferQuarantined {
        vault_policy: policy.key(),
        quarantine_request: quarantine.key(),
        request_id,
        proposed_recipient: quarantine.proposed_recipient,
        amount,
        reason,
        timestamp: now,
    });

    Ok(())
}

