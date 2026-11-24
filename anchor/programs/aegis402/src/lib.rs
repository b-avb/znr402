use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

declare_id!("3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB");

pub const MAX_VAULT_NAME_LEN: usize = 32;
pub const MAX_WHITELIST_LEN: usize = 16;
pub const MAX_URI_LEN: usize = 128;
pub const MAX_REASON_LEN: usize = 128;
pub const SECONDS_PER_DAY: i64 = 86_400;

#[program]
pub mod aegis402 {
    use super::*;

    /// Initializes a non-custodial Aegis402 policy account and an off-curve SPL Token vault.
    /// No private key exists on the Ed25519 curve for `vault_authority`; only this Rust
    /// program can sign outbound transfers after deterministic validator checks pass.
    pub fn initialize_vault(
        ctx: Context<InitializeVault>,
        vault_name: String,
        agent_signer: Pubkey,
        max_per_tx: u64,
        daily_cap: u64,
        initial_whitelist: Vec<Pubkey>,
    ) -> Result<()> {
        require!(
            !vault_name.is_empty() && vault_name.len() <= MAX_VAULT_NAME_LEN,
            AegisError::InvalidVaultName
        );
        require!(max_per_tx > 0, AegisError::InvalidLimitConfiguration);
        require!(daily_cap >= max_per_tx, AegisError::InvalidLimitConfiguration);
        validate_policy_inputs(agent_signer, &initial_whitelist)?;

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

    /// Updates agent key, spending caps, or destination allowlist.
    /// Strictly requires the isolated human `owner` cryptographic signature.
    pub fn update_policy(
        ctx: Context<OwnerManageVault>,
        new_agent_signer: Pubkey,
        new_max_per_tx: u64,
        new_daily_cap: u64,
        new_whitelist: Vec<Pubkey>,
    ) -> Result<()> {
        require!(new_max_per_tx > 0, AegisError::InvalidLimitConfiguration);
        require!(
            new_daily_cap >= new_max_per_tx,
            AegisError::InvalidLimitConfiguration
        );
        validate_policy_inputs(new_agent_signer, &new_whitelist)?;

        let policy = &mut ctx.accounts.vault_policy;
        policy.agent_signer = new_agent_signer;
        policy.max_per_tx = new_max_per_tx;
        policy.daily_cap = new_daily_cap;
        policy.whitelist = new_whitelist;

        emit!(PolicyUpdated {
            vault_policy: policy.key(),
            owner: policy.owner,
            agent_signer: policy.agent_signer,
            max_per_tx: policy.max_per_tx,
            daily_cap: policy.daily_cap,
        });

        Ok(())
    }

    /// Emergency kill-switch to freeze or unfreeze all autonomous agent activity.
    /// Strictly requires the isolated human `owner` signature.
    pub fn set_freeze(ctx: Context<OwnerManageVault>, is_frozen: bool) -> Result<()> {
        let policy = &mut ctx.accounts.vault_policy;
        policy.is_frozen = is_frozen;

        emit!(VaultFreezeToggled {
            vault_policy: policy.key(),
            owner: policy.owner,
            is_frozen,
            timestamp: Clock::get()?.unix_timestamp,
        });

        Ok(())
    }

    /// Executes an autonomous x402 payment from the off-curve PDA vault.
    /// Signed ONLY by `agent_signer` (zero human popup), enforced deterministically by Solana validators:
    /// 1. Vault must not be frozen.
    /// 2. `agent_signer` must match the authorized delegate.
    /// 3. `amount` must not exceed `max_per_tx`.
    /// 4. `recipient` must be in `whitelist` and own `destination_token_account`.
    /// 5. Rolling 24h spend (`Clock`) must not exceed `daily_cap`.
    /// Writes an immutable `PaymentReceipt` PDA preventing invoice replay attacks.
    pub fn execute_x402_payment(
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

        let authority_seeds: &[&[u8]] = &[
            b"vault_authority",
            policy_key.as_ref(),
            &[authority_bump],
        ];
        let signer_seeds = &[authority_seeds];

        let transfer_accounts = Transfer {
            from: ctx.accounts.vault_token_account.to_account_info(),
            to: ctx.accounts.destination_token_account.to_account_info(),
            authority: ctx.accounts.vault_authority.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                transfer_accounts,
                signer_seeds,
            ),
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

    /// Places an out-of-policy or unwhitelisted transfer into an on-chain Quarantine PDA
    /// WITHOUT moving any funds, triggering Out-of-Band human cryptographic review.
    pub fn create_quarantine_request(
        ctx: Context<CreateQuarantineRequest>,
        request_id: u64,
        amount: u64,
        invoice_hash: [u8; 32],
        reason: String,
    ) -> Result<()> {
        require!(amount > 0, AegisError::InvalidAmount);
        require!(
            reason.len() <= MAX_REASON_LEN,
            AegisError::ReasonTooLong
        );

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

    /// Out-of-Band resolution by the isolated human `owner` key (immune to Self-Approval Bypass).
    /// Either approves and releases the quarantined payment, or rejects and optionally freezes the agent.
    pub fn resolve_quarantine(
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

            let authority_seeds: &[&[u8]] = &[
                b"vault_authority",
                policy_key.as_ref(),
                &[authority_bump],
            ];
            let signer_seeds = &[authority_seeds];

            let transfer_accounts = Transfer {
                from: ctx.accounts.vault_token_account.to_account_info(),
                to: ctx.accounts.destination_token_account.to_account_info(),
                authority: ctx.accounts.vault_authority.to_account_info(),
            };
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    transfer_accounts,
                    signer_seeds,
                ),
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

    /// Non-custodial owner withdrawal: allows the human owner to withdraw any or all funds anytime.
    pub fn withdraw_owner(ctx: Context<WithdrawOwner>, amount: u64) -> Result<()> {
        require!(amount > 0, AegisError::InvalidAmount);

        let now = Clock::get()?.unix_timestamp;
        let policy_key = ctx.accounts.vault_policy.key();
        let authority_bump = ctx.accounts.vault_policy.authority_bump;
        let authority_seeds: &[&[u8]] = &[
            b"vault_authority",
            policy_key.as_ref(),
            &[authority_bump],
        ];
        let signer_seeds = &[authority_seeds];

        let transfer_accounts = Transfer {
            from: ctx.accounts.vault_token_account.to_account_info(),
            to: ctx.accounts.owner_token_account.to_account_info(),
            authority: ctx.accounts.vault_authority.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                transfer_accounts,
                signer_seeds,
            ),
            amount,
        )?;

        emit!(OwnerWithdrawn {
            vault_policy: policy_key,
            owner: ctx.accounts.owner.key(),
            owner_token_account: ctx.accounts.owner_token_account.key(),
            amount,
            timestamp: now,
        });

        Ok(())
    }
}

fn validate_policy_inputs(agent_signer: Pubkey, whitelist: &[Pubkey]) -> Result<()> {
    require!(
        agent_signer != Pubkey::default(),
        AegisError::InvalidAgentSigner
    );
    require!(
        whitelist.len() <= MAX_WHITELIST_LEN,
        AegisError::WhitelistTooLarge
    );
    for (i, entry) in whitelist.iter().enumerate() {
        require!(*entry != Pubkey::default(), AegisError::InvalidWhitelistEntry);
        for other in &whitelist[i + 1..] {
            require!(entry != other, AegisError::DuplicateWhitelistEntry);
        }
    }
    Ok(())
}

#[derive(Accounts)]
#[instruction(vault_name: String)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    pub token_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = owner,
        space = VaultPolicy::SPACE,
        seeds = [b"vault_policy", owner.key().as_ref(), vault_name.as_bytes()],
        bump
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    /// CHECK: Off-curve PDA that acts exclusively as SPL token authority via invoke_signed.
    #[account(
        seeds = [b"vault_authority", vault_policy.key().as_ref()],
        bump
    )]
    pub vault_authority: UncheckedAccount<'info>,

    #[account(
        init,
        payer = owner,
        seeds = [b"vault_tokens", vault_policy.key().as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = vault_authority
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct OwnerManageVault<'info> {
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner @ AegisError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,
}

#[derive(Accounts)]
#[instruction(amount: u64, invoice_hash: [u8; 32])]
pub struct ExecuteX402Payment<'info> {
    #[account(mut)]
    pub agent_signer: Signer<'info>,

    #[account(mut)]
    pub vault_policy: Account<'info, VaultPolicy>,

    /// CHECK: Off-curve PDA verified by seeds.
    #[account(
        seeds = [b"vault_authority", vault_policy.key().as_ref()],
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
        seeds = [b"x402_receipt", vault_policy.key().as_ref(), &invoice_hash],
        bump
    )]
    pub payment_receipt: Account<'info, PaymentReceipt>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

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
        seeds = [b"quarantine", vault_policy.key().as_ref(), &request_id.to_le_bytes()],
        bump
    )]
    pub quarantine_request: Account<'info, QuarantineRequest>,

    pub system_program: Program<'info, System>,
}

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
        seeds = [b"vault_authority", vault_policy.key().as_ref()],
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

#[derive(Accounts)]
pub struct WithdrawOwner<'info> {
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ AegisError::UnauthorizedOwner
    )]
    pub vault_policy: Account<'info, VaultPolicy>,

    /// CHECK: Off-curve PDA verified by seeds.
    #[account(
        seeds = [b"vault_authority", vault_policy.key().as_ref()],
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
        constraint = owner_token_account.mint == vault_policy.token_mint @ AegisError::MintMismatch,
        constraint = owner_token_account.owner == owner.key() @ AegisError::DestinationOwnerMismatch
    )]
    pub owner_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[account]
pub struct VaultPolicy {
    pub owner: Pubkey,
    pub agent_signer: Pubkey,
    pub token_mint: Pubkey,
    pub vault_token_account: Pubkey,
    pub vault_name: String,
    pub max_per_tx: u64,
    pub daily_cap: u64,
    pub spent_in_window: u64,
    pub window_start_ts: i64,
    pub is_frozen: bool,
    pub whitelist: Vec<Pubkey>,
    pub total_settled: u64,
    pub quarantine_count: u64,
    pub policy_bump: u8,
    pub authority_bump: u8,
}

impl VaultPolicy {
    pub const SPACE: usize = 8
        + 32 * 4
        + (4 + MAX_VAULT_NAME_LEN)
        + 8 * 3
        + 8
        + 1
        + (4 + 32 * MAX_WHITELIST_LEN)
        + 8 * 2
        + 1 * 2;
}

#[account]
pub struct PaymentReceipt {
    pub vault_policy: Pubkey,
    pub agent_signer: Pubkey,
    pub recipient: Pubkey,
    pub token_mint: Pubkey,
    pub amount: u64,
    pub invoice_hash: [u8; 32],
    pub resource_uri: String,
    pub paid_at: i64,
    pub bump: u8,
}

impl PaymentReceipt {
    pub const SPACE: usize = 8 + 32 * 4 + 8 + 32 + (4 + MAX_URI_LEN) + 8 + 1;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq)]
pub enum QuarantineStatus {
    Pending,
    Approved,
    Rejected,
}

#[account]
pub struct QuarantineRequest {
    pub vault_policy: Pubkey,
    pub request_id: u64,
    pub proposed_recipient: Pubkey,
    pub amount: u64,
    pub invoice_hash: [u8; 32],
    pub reason: String,
    pub status: QuarantineStatus,
    pub created_at: i64,
    pub resolved_at: i64,
    pub bump: u8,
}

impl QuarantineRequest {
    pub const SPACE: usize = 8 + 32 + 8 + 32 + 8 + 32 + (4 + MAX_REASON_LEN) + 1 + 8 * 2 + 1;
}

#[event]
pub struct VaultInitialized {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub agent_signer: Pubkey,
    pub token_mint: Pubkey,
    pub max_per_tx: u64,
    pub daily_cap: u64,
    pub timestamp: i64,
}

#[event]
pub struct PolicyUpdated {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub agent_signer: Pubkey,
    pub max_per_tx: u64,
    pub daily_cap: u64,
}

#[event]
pub struct VaultFreezeToggled {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub is_frozen: bool,
    pub timestamp: i64,
}

#[event]
pub struct X402PaymentSettled {
    pub vault_policy: Pubkey,
    pub receipt: Pubkey,
    pub agent_signer: Pubkey,
    pub recipient: Pubkey,
    pub amount: u64,
    pub invoice_hash: [u8; 32],
    pub resource_uri: String,
    pub timestamp: i64,
}

#[event]
pub struct TransferQuarantined {
    pub vault_policy: Pubkey,
    pub quarantine_request: Pubkey,
    pub request_id: u64,
    pub proposed_recipient: Pubkey,
    pub amount: u64,
    pub reason: String,
    pub timestamp: i64,
}

#[event]
pub struct QuarantineResolved {
    pub vault_policy: Pubkey,
    pub quarantine_request: Pubkey,
    pub approved: bool,
    pub vault_frozen: bool,
    pub timestamp: i64,
}

#[event]
pub struct OwnerWithdrawn {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub owner_token_account: Pubkey,
    pub amount: u64,
    pub timestamp: i64,
}

#[error_code]
pub enum AegisError {
    #[msg("Vault name must be between 1 and 32 bytes.")]
    InvalidVaultName,
    #[msg("Spending limits must be positive and daily_cap >= max_per_tx.")]
    InvalidLimitConfiguration,
    #[msg("Recipient allowlist exceeds maximum capacity (16).")]
    WhitelistTooLarge,
    #[msg("Vault is currently frozen by owner emergency kill-switch.")]
    VaultFrozen,
    #[msg("Signer does not match the authorized agent session key.")]
    UnauthorizedAgent,
    #[msg("Signer does not match the isolated human vault owner.")]
    UnauthorizedOwner,
    #[msg("Transfer amount must be greater than zero.")]
    InvalidAmount,
    #[msg("Blocked by Aegis402: amount exceeds per-transaction cap.")]
    ExceedsMaxPerTx,
    #[msg("Blocked by Aegis402: recipient is not in the vault allowlist.")]
    RecipientNotWhitelisted,
    #[msg("Blocked by Aegis402: transfer exceeds 24-hour rolling spending cap.")]
    ExceedsDailyCap,
    #[msg("Arithmetic overflow in vault accounting.")]
    MathOverflow,
    #[msg("Provided token account does not match the vault's PDA token account.")]
    InvalidVaultTokenAccount,
    #[msg("Token mint does not match vault policy mint.")]
    MintMismatch,
    #[msg("Destination token account owner does not match recipient.")]
    DestinationOwnerMismatch,
    #[msg("Resource URI exceeds 128 bytes.")]
    UriTooLong,
    #[msg("Quarantine reason exceeds 128 bytes.")]
    ReasonTooLong,
    #[msg("Quarantine request does not belong to this vault policy.")]
    QuarantineVaultMismatch,
    #[msg("Quarantine request has already been resolved.")]
    QuarantineAlreadyResolved,
    #[msg("Destination token account cannot be the vault token account.")]
    SelfTransferNotAllowed,
    #[msg("Agent signer cannot be the default pubkey.")]
    InvalidAgentSigner,
    #[msg("Whitelist entry cannot be the default pubkey.")]
    InvalidWhitelistEntry,
    #[msg("Whitelist cannot contain duplicate addresses.")]
    DuplicateWhitelistEntry,
    #[msg("Provided destination account is not an initialized SPL token account.")]
    InvalidTokenAccount,
    #[msg("Destination token account is not owned by the SPL Token program.")]
    InvalidTokenAccountOwner,
    #[msg("Quarantine request_id must equal vault_policy.quarantine_count + 1.")]
    InvalidQuarantineRequestId,
}
