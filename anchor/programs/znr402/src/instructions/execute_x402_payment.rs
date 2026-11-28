use anchor_lang::prelude::*;
use anchor_spl::token::{Token, TokenAccount};

use crate::constants::{
    MAX_URI_LEN, SEED_VAULT_AUTHORITY, SEED_WHITELIST, SEED_X402_RECEIPT,
};
use crate::errors::ZnrError;
use crate::events::X402PaymentSettled;
use crate::state::{PaymentReceipt, VaultPolicy, WhitelistEntry};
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
        address = vault_policy.vault_token_account @ ZnrError::InvalidVaultTokenAccount
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    /// CHECK: Recipient wallet pubkey checked against `whitelist_entry` PDA or `vault_policy.whitelist`,
    /// and against `destination_token_account.owner`.
    pub recipient: UncheckedAccount<'info>,

    #[account(
        mut,
        constraint = destination_token_account.key() != vault_token_account.key() @ ZnrError::SelfTransferNotAllowed,
        constraint = destination_token_account.mint == vault_policy.token_mint @ ZnrError::MintMismatch,
        constraint = destination_token_account.owner == recipient.key() @ ZnrError::DestinationOwnerMismatch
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

    /// Optional scalable `WhitelistEntry` PDA (`O(1)` lookup, unlimited recipients).
    /// When omitted, falls back to the legacy inline `vault_policy.whitelist` Vec.
    #[account(
        seeds = [SEED_WHITELIST, vault_policy.key().as_ref(), recipient.key().as_ref()],
        bump = whitelist_entry.bump,
        has_one = vault_policy @ ZnrError::WhitelistVaultMismatch
    )]
    pub whitelist_entry: Option<Account<'info, WhitelistEntry>>,
}

/// Executes an autonomous x402 payment from the off-curve PDA vault.
/// Signed ONLY by `agent_signer` (zero human popup), enforced deterministically by Solana validators:
/// 1. Vault must not be frozen.
/// 2. `agent_signer` must match the authorized delegate.
/// 3. `amount` must not exceed `max_per_tx`.
/// 4. `recipient` must not be `vault_policy` or `vault_authority` (`R1-C5a`), must have a valid
///    `whitelist_entry` PDA or be in `vault_policy.whitelist`, and must own `destination_token_account`.
/// 5. 24h inactivity-clamped window spend (`Clock`, resets after `> SECONDS_PER_DAY` idle) must not exceed `daily_cap`.
/// Writes an immutable `PaymentReceipt` PDA preventing invoice replay attacks.
pub fn handler(
    ctx: Context<ExecuteX402Payment>,
    amount: u64,
    invoice_hash: [u8; 32],
    resource_uri: String,
) -> Result<()> {
    require!(amount > 0, ZnrError::InvalidAmount);
    require!(resource_uri.len() <= MAX_URI_LEN, ZnrError::UriTooLong);

    let now = Clock::get()?.unix_timestamp;
    let policy_key = ctx.accounts.vault_policy.key();
    let recipient_key = ctx.accounts.recipient.key();
    require!(
        recipient_key != policy_key && recipient_key != ctx.accounts.vault_authority.key(),
        ZnrError::SelfTransferNotAllowed
    );

    let authority_bump = ctx.accounts.vault_policy.authority_bump;
    let has_whitelist_pda = ctx
        .accounts
        .whitelist_entry
        .as_ref()
        .map(|entry| entry.recipient == recipient_key)
        .unwrap_or(false);

    ctx.accounts.vault_policy.validate_and_record_spend(
        &ctx.accounts.agent_signer.key(),
        &recipient_key,
        has_whitelist_pda,
        amount,
        now,
    )?;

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
