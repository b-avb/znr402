use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Allocate, Assign, Transfer as SystemTransfer};
use anchor_spl::token;
use anchor_spl::token_2022;
use anchor_spl::token_interface::{TokenAccount, TokenInterface};

use crate::constants::{SEED_VAULT_AUTHORITY, SEED_X402_RECEIPT};
use crate::errors::ZnrError;
use crate::events::QuarantineResolved;
use crate::state::{PaymentReceipt, QuarantineRequest, QuarantineStatus, VaultPolicy};
use crate::utils::transfer_from_vault;

#[derive(Accounts)]
pub struct ResolveQuarantine<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner @ ZnrError::UnauthorizedOwner
    )]
    pub vault_policy: Box<Account<'info, VaultPolicy>>,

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
    pub vault_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        has_one = vault_policy @ ZnrError::QuarantineVaultMismatch
    )]
    pub quarantine_request: Box<Account<'info, QuarantineRequest>>,

    /// CHECK: Validated manually via TokenAccount::try_deserialize only when `approve == true`,
    /// allowing `resolve_quarantine(false, ...)` to succeed even if `proposed_recipient` has no ATA.
    #[account(mut)]
    pub destination_token_account: UncheckedAccount<'info>,

    pub token_program: Interface<'info, TokenInterface>,

    /// CHECK: Initialized manually via invoke_signed ONLY when `approve == true`.
    #[account(
        mut,
        seeds = [SEED_X402_RECEIPT, vault_policy.key().as_ref(), quarantine_request.invoice_hash.as_ref()],
        bump
    )]
    pub payment_receipt: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

/// Out-of-Band resolution by the isolated human `owner` key (immune to Self-Approval Bypass).
/// Either approves and releases the quarantined payment (atomically initializing a `PaymentReceipt` PDA
/// to prevent `invoice_hash` replay/double-spend, `R1-C1`), or rejects and optionally freezes the agent.
pub fn handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, ResolveQuarantine<'info>>,
    approve: bool,
    freeze_agent_on_reject: bool,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let policy_key = ctx.accounts.vault_policy.key();
    let authority_key = ctx.accounts.vault_authority.key();
    let authority_bump = ctx.accounts.vault_policy.authority_bump;
    let agent_signer_key = ctx.accounts.vault_policy.agent_signer;
    let token_mint_key = ctx.accounts.vault_policy.token_mint;

    require!(
        ctx.accounts.quarantine_request.status == QuarantineStatus::Pending,
        ZnrError::QuarantineAlreadyResolved
    );

    let quarantine_key = ctx.accounts.quarantine_request.key();
    let request_id = ctx.accounts.quarantine_request.request_id;
    let transfer_amount = ctx.accounts.quarantine_request.amount;
    let proposed_recipient = ctx.accounts.quarantine_request.proposed_recipient;
    let invoice_hash = ctx.accounts.quarantine_request.invoice_hash;

    if approve {
        require!(
            !ctx.accounts.vault_policy.is_frozen,
            ZnrError::VaultFrozen
        );
        require!(
            proposed_recipient != policy_key && proposed_recipient != authority_key,
            ZnrError::SelfTransferNotAllowed
        );

        let tp_key = ctx.accounts.token_program.key();
        require!(
            tp_key == token::ID || tp_key == token_2022::ID,
            ZnrError::InvalidTokenAccountOwner
        );

        let dest_info = ctx.accounts.destination_token_account.to_account_info();
        require!(
            dest_info.key() != ctx.accounts.vault_token_account.key(),
            ZnrError::SelfTransferNotAllowed
        );
        require_keys_eq!(
            *dest_info.owner,
            tp_key,
            ZnrError::InvalidTokenAccountOwner
        );
        {
            let dest_data = dest_info.try_borrow_data()?;
            let mut dest_slice: &[u8] = &dest_data;
            let dest_token = TokenAccount::try_deserialize(&mut dest_slice)
                .map_err(|_| error!(ZnrError::InvalidTokenAccount))?;
            require!(
                dest_token.mint == token_mint_key,
                ZnrError::MintMismatch
            );
            require!(
                dest_token.owner == proposed_recipient,
                ZnrError::DestinationOwnerMismatch
            );
        }

        let receipt_info = ctx.accounts.payment_receipt.to_account_info();
        require!(
            receipt_info.owner == &anchor_lang::solana_program::system_program::ID
                && receipt_info.data_is_empty(),
            ZnrError::InvoiceAlreadySettled
        );
        require_keys_neq!(
            ctx.accounts.owner.key(),
            receipt_info.key(),
            ZnrError::SelfTransferNotAllowed
        );

        ctx.accounts.quarantine_request.resolved_at = now;
        ctx.accounts.quarantine_request.status = QuarantineStatus::Approved;
        ctx.accounts.vault_policy.record_settled(transfer_amount)?;

        transfer_from_vault(
            ctx.accounts.token_program.to_account_info(),
            ctx.accounts.vault_token_account.to_account_info(),
            dest_info,
            ctx.accounts.vault_authority.to_account_info(),
            &token_mint_key,
            ctx.remaining_accounts.first(),
            &policy_key,
            authority_bump,
            transfer_amount,
        )?;

        let receipt_bump = ctx.bumps.payment_receipt;
        let rent_lamports = Rent::get()?.minimum_balance(PaymentReceipt::SPACE).max(1);
        let current_lamports = receipt_info.lamports();
        if current_lamports < rent_lamports {
            let missing_lamports = rent_lamports.saturating_sub(current_lamports);
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    SystemTransfer {
                        from: ctx.accounts.owner.to_account_info(),
                        to: receipt_info.clone(),
                    },
                ),
                missing_lamports,
            )?;
        }

        let receipt_seeds: &[&[u8]] = &[
            SEED_X402_RECEIPT,
            policy_key.as_ref(),
            &invoice_hash,
            &[receipt_bump],
        ];
        let receipt_signer_seeds = &[receipt_seeds];

        system_program::allocate(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                Allocate {
                    account_to_allocate: receipt_info.clone(),
                },
                receipt_signer_seeds,
            ),
            PaymentReceipt::SPACE as u64,
        )?;

        system_program::assign(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                Assign {
                    account_to_assign: receipt_info.clone(),
                },
                receipt_signer_seeds,
            ),
            &crate::ID,
        )?;

        let receipt_record = PaymentReceipt {
            vault_policy: policy_key,
            agent_signer: agent_signer_key,
            recipient: proposed_recipient,
            token_mint: token_mint_key,
            amount: transfer_amount,
            invoice_hash,
            resource_uri: format!("quarantine:{}", request_id),
            paid_at: now,
            bump: receipt_bump,
        };
        {
            let mut receipt_data = receipt_info.try_borrow_mut_data()?;
            let mut writer: &mut [u8] = &mut receipt_data;
            receipt_record.try_serialize(&mut writer)?;
        }
    } else {
        ctx.accounts.quarantine_request.resolved_at = now;
        ctx.accounts.quarantine_request.status = QuarantineStatus::Rejected;
        if freeze_agent_on_reject {
            ctx.accounts.vault_policy.is_frozen = true;
        }
    }

    emit!(QuarantineResolved {
        vault_policy: policy_key,
        quarantine_request: quarantine_key,
        approved: approve,
        vault_frozen: ctx.accounts.vault_policy.is_frozen,
        timestamp: now,
    });

    Ok(())
}

