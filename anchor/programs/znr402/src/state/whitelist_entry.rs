use anchor_lang::prelude::*;

#[account]
pub struct WhitelistEntry {
    pub vault_policy: Pubkey,
    pub recipient: Pubkey,
    pub added_at: i64,
    pub bump: u8,
}

impl WhitelistEntry {
    pub const SPACE: usize = 8 + 32 + 32 + 8 + 1;
}

