use anchor_lang::prelude::*;

use crate::constants::{MAX_VAULT_NAME_LEN, MAX_WHITELIST_LEN};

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

