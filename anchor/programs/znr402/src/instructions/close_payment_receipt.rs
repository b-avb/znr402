use anchor_lang::prelude::*;

use crate::errors::ZnrError;
use crate::events::PaymentReceiptClosed;
use crate::state::{PaymentReceipt, VaultPolicy};

#[derive(Accounts)]
pub struct ClosePaymentReceipt<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ ZnrError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    #[account(
        mut,
        has_one = vault_policy @ ZnrError::ReceiptVaultMismatch,
        close = owner
    )]
    pub payment_receipt: Account<'info, PaymentReceipt>,
}

/// Closes an archived `PaymentReceipt` PDA and reclaims its ~0.0031 SOL rent-exempt deposit
/// back to the isolated human `owner`, cutting net x402 settlement overhead to the 5,000-lamport base fee.
/// Strictly requires the `owner` signature so a compromised `agent_signer` can never erase replay locks.
pub fn handler(ctx: Context<ClosePaymentReceipt>) -> Result<()> {
    let receipt_info = ctx.accounts.payment_receipt.to_account_info();
    let lamports_reclaimed = receipt_info.lamports();
    let invoice_hash = ctx.accounts.payment_receipt.invoice_hash;
    let receipt_key = ctx.accounts.payment_receipt.key();

    emit!(PaymentReceiptClosed {
        vault_policy: ctx.accounts.vault_policy.key(),
        owner: ctx.accounts.owner.key(),
        receipt: receipt_key,
        invoice_hash,
        lamports_reclaimed,
        timestamp: Clock::get()?.unix_timestamp,
    });

    Ok(())
}
