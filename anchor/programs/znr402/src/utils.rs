use anchor_lang::prelude::*;
use anchor_spl::token::{self, Transfer};

use crate::constants::{MAX_WHITELIST_LEN, SEED_VAULT_AUTHORITY};
use crate::errors::ZnrError;

/// Deterministically reconstructs the off-curve `vault_authority` PDA from `vault_policy` and its canonical bump.
pub fn derive_vault_authority(policy_key: &Pubkey, authority_bump: u8) -> Pubkey {
    Pubkey::create_program_address(
        &[SEED_VAULT_AUTHORITY, policy_key.as_ref(), &[authority_bump]],
        &crate::ID,
    )
    .unwrap_or_else(|_| {
        Pubkey::find_program_address(&[SEED_VAULT_AUTHORITY, policy_key.as_ref()], &crate::ID).0
    })
}

/// Validates agent key isolation (`agent_signer != default && agent_signer != owner`)
/// and recipient allowlist hygiene (non-default, unique, <= 16 entries, and never `vault_policy` or `vault_authority`).
pub fn validate_policy_inputs(
    owner: Pubkey,
    agent_signer: Pubkey,
    policy_key: Pubkey,
    vault_authority: Pubkey,
    whitelist: &[Pubkey],
) -> Result<()> {
    require!(
        agent_signer != Pubkey::default()
            && agent_signer != owner
            && agent_signer != policy_key
            && agent_signer != vault_authority,
        ZnrError::InvalidAgentSigner
    );
    require!(
        whitelist.len() <= MAX_WHITELIST_LEN,
        ZnrError::WhitelistTooLarge
    );
    for (i, entry) in whitelist.iter().enumerate() {
        require!(*entry != Pubkey::default(), ZnrError::InvalidWhitelistEntry);
        require!(
            *entry != policy_key && *entry != vault_authority,
            ZnrError::SelfTransferNotAllowed
        );
        for other in &whitelist[i + 1..] {
            require!(entry != other, ZnrError::DuplicateWhitelistEntry);
        }
    }
    Ok(())
}

pub fn transfer_from_vault<'info>(
    token_program: AccountInfo<'info>,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    policy_key: &Pubkey,
    authority_bump: u8,
    amount: u64,
) -> Result<()> {
    let authority_seeds: &[&[u8]] = &[
        SEED_VAULT_AUTHORITY,
        policy_key.as_ref(),
        &[authority_bump],
    ];
    let signer_seeds = &[authority_seeds];

    let transfer_accounts = Transfer {
        from,
        to,
        authority,
    };

    token::transfer(
        CpiContext::new_with_signer(token_program, transfer_accounts, signer_seeds),
        amount,
    )
}

