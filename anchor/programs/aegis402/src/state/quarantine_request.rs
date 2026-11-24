use anchor_lang::prelude::*;

use crate::constants::MAX_REASON_LEN;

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

