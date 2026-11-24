use anchor_lang::prelude::*;
use anchor_spl::token::{self, Transfer};

use crate::constants::{MAX_WHITELIST_LEN, SEED_VAULT_AUTHORITY};
use crate::errors::AegisError;

pub fn validate_policy_inputs(agent_signer: Pubkey, whitelist: &[Pubkey]) -> Result<()> {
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

