use anchor_lang::prelude::*;
use anchor_spl::token::{Token, TokenAccount};

use crate::constants::{
    MAX_URI_LEN, SECONDS_PER_DAY, SEED_VAULT_AUTHORITY, SEED_X402_RECEIPT,
};
use crate::errors::AegisError;
use crate::events::X402PaymentSettled;
use crate::state::{PaymentReceipt, VaultPolicy};
use crate::utils::transfer_from_vault;

#[derive(Accounts)]
#[instruction(amount: u64, invoice_hash: [u8; 32])]
pub struct ExecuteX402Payment<'info> {
    #[account(mut)]
    pub agent_signer: Signer<'info>,

    #[account(mut)]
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

    /// CHECK: Recipient wallet pubkey checked against `vault_policy.whitelist` and destination token owner.
    pub recipient: UncheckedAccount<'info>,

    #[account(
        mut,
        constraint = destination_token_account.key() != vault_token_account.key() @ AegisError::SelfTransferNotAllowed,
        constraint = destination_token_account.mint == vault_policy.token_mint @ AegisError::MintMismatch,
        constraint = destination_token_account.owner == recipient.key() @ AegisError::DestinationOwnerMismatch
    )]
    pub destination_token_account: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = agent_signer,
        space = PaymentReceipt::SPACE,
        seeds = [SEED_X402_RECEIPT, vault_policy.key().as_ref(), &invoice_hash],
        bump
    )]
    pub payment_receipt: Account<'info, PaymentReceipt>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Executes an autonomous x402 payment from the off-curve PDA vault.
/// Signed ONLY by `agent_signer` (zero human popup), enforced deterministically by Solana validators:
/// 1. Vault must not be frozen.
/// 2. `agent_signer` must match the authorized delegate.
/// 3. `amount` must not exceed `max_per_tx`.
/// 4. `recipient` must be in `whitelist` and own `destination_token_account`.
/// 5. Rolling 24h spend (`Clock`) must not exceed `daily_cap`.
/// Writes an immutable `PaymentReceipt` PDA preventing invoice replay attacks.
pub fn handler(
    ctx: Context<ExecuteX402Payment>,
    amount: u64,
    invoice_hash: [u8; 32],
    resource_uri: String,
) -> Result<()> {
    require!(amount > 0, AegisError::InvalidAmount);
    require!(resource_uri.len() <= MAX_URI_LEN, AegisError::UriTooLong);

    let now = Clock::get()?.unix_timestamp;
    let policy_key = ctx.accounts.vault_policy.key();
    let authority_bump = ctx.accounts.vault_policy.authority_bump;

    {
        let policy = &mut ctx.accounts.vault_policy;
        require!(!policy.is_frozen, AegisError::VaultFrozen);
        require!(
            ctx.accounts.agent_signer.key() == policy.agent_signer,
            AegisError::UnauthorizedAgent
        );
        require!(amount <= policy.max_per_tx, AegisError::ExceedsMaxPerTx);
        require!(
            policy.whitelist.contains(&ctx.accounts.recipient.key()),
            AegisError::RecipientNotWhitelisted
        );

        if now.saturating_sub(policy.window_start_ts) >= SECONDS_PER_DAY {
            policy.window_start_ts = now;
            policy.spent_in_window = 0;
        }

        let updated_window_spend = policy
            .spent_in_window
            .checked_add(amount)
            .ok_or(AegisError::MathOverflow)?;
        require!(
            updated_window_spend <= policy.daily_cap,
            AegisError::ExceedsDailyCap
        );

        policy.spent_in_window = updated_window_spend;
        policy.total_settled = policy
            .total_settled
            .checked_add(amount)
            .ok_or(AegisError::MathOverflow)?;
    }

    transfer_from_vault(
        ctx.accounts.token_program.to_account_info(),
        ctx.accounts.vault_token_account.to_account_info(),
        ctx.accounts.destination_token_account.to_account_info(),
        ctx.accounts.vault_authority.to_account_info(),
        &policy_key,
        authority_bump,
        amount,
    )?;

    let receipt = &mut ctx.accounts.payment_receipt;
    receipt.vault_policy = policy_key;
    receipt.agent_signer = ctx.accounts.agent_signer.key();
    receipt.recipient = ctx.accounts.recipient.key();
    receipt.token_mint = ctx.accounts.vault_policy.token_mint;
    receipt.amount = amount;
    receipt.invoice_hash = invoice_hash;
    receipt.resource_uri = resource_uri.clone();
    receipt.paid_at = now;
    receipt.bump = ctx.bumps.payment_receipt;

    emit!(X402PaymentSettled {
        vault_policy: policy_key,
        receipt: receipt.key(),
        agent_signer: receipt.agent_signer,
        recipient: receipt.recipient,
        amount,
        invoice_hash,
        resource_uri,
        timestamp: now,
    });

    Ok(())
}

