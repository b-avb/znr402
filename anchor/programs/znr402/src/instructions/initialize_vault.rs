use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::constants::{
    MAX_VAULT_NAME_LEN, SEED_VAULT_AUTHORITY, SEED_VAULT_POLICY, SEED_VAULT_TOKENS,
};
use crate::errors::ZnrError;
use crate::events::VaultInitialized;
use crate::state::VaultPolicy;
use crate::utils::validate_policy_inputs;

#[derive(Accounts)]
#[instruction(vault_name: String)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mint::token_program = token_program
    )]
    pub token_mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = owner,
        space = VaultPolicy::SPACE,
        seeds = [SEED_VAULT_POLICY, owner.key().as_ref(), vault_name.as_bytes()],
        bump
    )]
    pub vault_policy: Box<Account<'info, VaultPolicy>>,

    /// CHECK: Off-curve PDA that acts exclusively as SPL token authority via invoke_signed.
    #[account(
        seeds = [SEED_VAULT_AUTHORITY, vault_policy.key().as_ref()],
        bump
    )]
    pub vault_authority: UncheckedAccount<'info>,

    #[account(
        init,
        payer = owner,
        seeds = [SEED_VAULT_TOKENS, vault_policy.key().as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = vault_authority,
        token::token_program = token_program
    )]
    pub vault_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

/// Initializes a non-custodial ZNR402 policy account and an off-curve SPL Token vault.
/// No private key exists on the Ed25519 curve for `vault_authority`; only this Rust
/// program can sign outbound transfers after deterministic validator checks pass.
/// Note (`R1-C4`): Empty or whitespace-only `vault_name` values fail in-handler with
/// `InvalidVaultName (6000)`, while names exceeding 32 bytes are deterministically rejected
/// at the Solana runtime PDA seed boundary before `handler` executes.
pub fn handler(
    ctx: Context<InitializeVault>,
    vault_name: String,
    agent_signer: Pubkey,
    max_per_tx: u64,
    daily_cap: u64,
    initial_whitelist: Vec<Pubkey>,
) -> Result<()> {
    require!(
        !vault_name.trim().is_empty() && vault_name.len() <= MAX_VAULT_NAME_LEN,
        ZnrError::InvalidVaultName
    );
    require!(max_per_tx > 0, ZnrError::InvalidLimitConfiguration);
    require!(daily_cap >= max_per_tx, ZnrError::InvalidLimitConfiguration);
    validate_policy_inputs(
        ctx.accounts.owner.key(),
        agent_signer,
        ctx.accounts.vault_policy.key(),
        ctx.accounts.vault_authority.key(),
        &initial_whitelist,
    )?;

    let now = Clock::get()?.unix_timestamp;
    let policy = &mut ctx.accounts.vault_policy;
    policy.owner = ctx.accounts.owner.key();
    policy.agent_signer = agent_signer;
    policy.token_mint = ctx.accounts.token_mint.key();
    policy.vault_token_account = ctx.accounts.vault_token_account.key();
    policy.vault_name = vault_name;
    policy.max_per_tx = max_per_tx;
    policy.daily_cap = daily_cap;
    policy.spent_in_window = 0;
    policy.window_start_ts = now;
    policy.is_frozen = false;
    policy.whitelist = initial_whitelist;
    policy.total_settled = 0;
    policy.quarantine_count = 0;
    policy.policy_bump = ctx.bumps.vault_policy;
    policy.authority_bump = ctx.bumps.vault_authority;

    emit!(VaultInitialized {
        vault_policy: policy.key(),
        owner: policy.owner,
        agent_signer: policy.agent_signer,
        token_mint: policy.token_mint,
        max_per_tx,
        daily_cap,
        timestamp: now,
    });

    Ok(())
}

