use anchor_lang::prelude::*;
use anchor_lang::Discriminator;

use crate::errors::ZnrError;

#[account]
pub struct WhitelistEntry {
    pub vault_policy: Pubkey,
    pub recipient: Pubkey,
    pub added_at: i64,
    pub bump: u8,
    /// Optional per-merchant spending ceiling in base token units.
    /// `0` inherits `vault_policy.max_per_tx`; `> 0` enforces `amount <= max_per_tx` per merchant.
    pub max_per_tx: u64,
}

impl WhitelistEntry {
    /// Legacy v1 layout size deployed prior to per-merchant sub-caps (`max_per_tx` defaults to `0`).
    pub const LEGACY_SPACE: usize = 8 + 32 + 32 + 8 + 1;
    /// Current v2 layout size including `max_per_tx: u64`.
    pub const SPACE: usize = Self::LEGACY_SPACE + 8;

    /// Decodes both legacy 81-byte v1 (`max_per_tx = 0`) and 89-byte v2 `WhitelistEntry` accounts.
    pub fn decode_account_info(info: &AccountInfo) -> Result<Self> {
        require_keys_eq!(*info.owner, crate::ID, ZnrError::InvalidWhitelistAccount);
        let data = info.try_borrow_data()?;
        require!(
            data.len() >= Self::LEGACY_SPACE,
            ZnrError::InvalidWhitelistAccount
        );
        require!(
            data[0..8] == Self::DISCRIMINATOR,
            ZnrError::InvalidWhitelistAccount
        );

        let vault_policy = Pubkey::new_from_array(
            data[8..40]
                .try_into()
                .map_err(|_| error!(ZnrError::InvalidWhitelistAccount))?,
        );
        let recipient = Pubkey::new_from_array(
            data[40..72]
                .try_into()
                .map_err(|_| error!(ZnrError::InvalidWhitelistAccount))?,
        );
        let added_at = i64::from_le_bytes(
            data[72..80]
                .try_into()
                .map_err(|_| error!(ZnrError::InvalidWhitelistAccount))?,
        );
        let bump = data[80];
        let max_per_tx = if data.len() >= Self::SPACE {
            u64::from_le_bytes(
                data[81..89]
                    .try_into()
                    .map_err(|_| error!(ZnrError::InvalidWhitelistAccount))?,
            )
        } else {
            0
        };

        Ok(Self {
            vault_policy,
            recipient,
            added_at,
            bump,
            max_per_tx,
        })
    }
}


