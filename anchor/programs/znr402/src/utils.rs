use anchor_lang::prelude::*;
use anchor_spl::token::{self, Transfer};
use anchor_spl::token_2022;
use anchor_spl::token_interface::{self, Mint, TransferChecked};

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

/// Transfers SPL or Token-2022 tokens out of the off-curve `vault_token_account` PDA.
/// - When `optional_mint_info` is provided (required for Token-2022, optional for classic SPL Token),
///   executes `token_interface::transfer_checked` verifying mint identity and decimals.
/// - When `optional_mint_info` is `None` on classic SPL Token (`Tokenkeg`), executes `token::transfer`
///   preserving 100% backward compatibility with 10-account `@znr402/mcp@0.1.0` callers.
#[allow(clippy::too_many_arguments)]
pub fn transfer_from_vault<'info>(
    token_program: AccountInfo<'info>,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    expected_mint: &Pubkey,
    optional_mint_info: Option<&AccountInfo<'info>>,
    policy_key: &Pubkey,
    authority_bump: u8,
    amount: u64,
) -> Result<()> {
    let tp_key = token_program.key();
    require!(
        tp_key == token::ID || tp_key == token_2022::ID,
        ZnrError::InvalidTokenAccountOwner
    );
    require_keys_eq!(*from.owner, tp_key, ZnrError::InvalidTokenAccountOwner);
    require_keys_eq!(*to.owner, tp_key, ZnrError::InvalidTokenAccountOwner);

    let authority_seeds: &[&[u8]] = &[
        SEED_VAULT_AUTHORITY,
        policy_key.as_ref(),
        &[authority_bump],
    ];
    let signer_seeds = &[authority_seeds];

    if let Some(mint_info) = optional_mint_info {
        require_keys_eq!(mint_info.key(), *expected_mint, ZnrError::MintMismatch);
        require_keys_eq!(*mint_info.owner, tp_key, ZnrError::InvalidTokenAccountOwner);
        let decimals = {
            let mint_data = mint_info.try_borrow_data()?;
            let mut slice: &[u8] = &mint_data;
            let decoded_mint =
                Mint::try_deserialize(&mut slice).map_err(|_| error!(ZnrError::MintMismatch))?;
            decoded_mint.decimals
        };

        let checked_accounts = TransferChecked {
            from,
            mint: mint_info.clone(),
            to,
            authority,
        };
        return token_interface::transfer_checked(
            CpiContext::new_with_signer(token_program, checked_accounts, signer_seeds),
            amount,
            decimals,
        );
    }

    require_keys_eq!(tp_key, token::ID, ZnrError::MissingTokenMint);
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

/// Safely closes a program-owned PDA account, transferring all lamports to `sol_destination`,
/// reassigning ownership to the System Program, and truncating data to 0 bytes.
pub fn close_program_pda<'info>(
    pda_info: &AccountInfo<'info>,
    sol_destination: &AccountInfo<'info>,
) -> Result<u64> {
    require_keys_neq!(
        pda_info.key(),
        sol_destination.key(),
        ZnrError::SelfTransferNotAllowed
    );
    let reclaimed = pda_info.lamports();
    let dest_lamports = sol_destination.lamports();
    **sol_destination.try_borrow_mut_lamports()? = dest_lamports
        .checked_add(reclaimed)
        .ok_or(ZnrError::MathOverflow)?;
    **pda_info.try_borrow_mut_lamports()? = 0;

    pda_info.assign(&anchor_lang::solana_program::system_program::ID);
    pda_info.realloc(0, false)?;
    Ok(reclaimed)
}


