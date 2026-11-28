use anchor_lang::prelude::*;

use crate::constants::MAX_URI_LEN;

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

