use anchor_lang::prelude::*;

use crate::constants::{MAX_REASON_LEN, SEED_QUARANTINE};
use crate::errors::ZnrError;
use crate::events::TransferQuarantined;
use crate::state::{QuarantineRequest, QuarantineStatus, VaultPolicy};
use crate::utils::derive_vault_authority;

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
    require!(amount > 0, ZnrError::InvalidAmount);
    require!(!reason.trim().is_empty(), ZnrError::InvalidQuarantineReason);
    require!(reason.len() <= MAX_REASON_LEN, ZnrError::ReasonTooLong);

    let proposed_recipient = ctx.accounts.proposed_recipient.key();
    require!(
        proposed_recipient != Pubkey::default(),
        ZnrError::InvalidWhitelistEntry
    );

    let policy_key = ctx.accounts.vault_policy.key();
    let vault_authority =
        derive_vault_authority(&policy_key, ctx.accounts.vault_policy.authority_bump);
    require!(
        proposed_recipient != policy_key && proposed_recipient != vault_authority,
        ZnrError::SelfTransferNotAllowed
    );

    let now = Clock::get()?.unix_timestamp;
    let policy = &mut ctx.accounts.vault_policy;
    policy.assert_agent_active(&ctx.accounts.agent_signer.key())?;
    policy.advance_quarantine_count(request_id)?;

    let quarantine = &mut ctx.accounts.quarantine_request;
    quarantine.vault_policy = policy_key;
    quarantine.request_id = request_id;
    quarantine.proposed_recipient = proposed_recipient;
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

