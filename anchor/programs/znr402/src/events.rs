use anchor_lang::prelude::*;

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

#[event]
pub struct WhitelistEntryAdded {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub recipient: Pubkey,
    pub whitelist_entry: Pubkey,
    pub timestamp: i64,
}

#[event]
pub struct WhitelistEntryRemoved {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub recipient: Pubkey,
    pub whitelist_entry: Pubkey,
    pub timestamp: i64,
}

#[event]
pub struct QuarantineClosed {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub quarantine_request: Pubkey,
    pub request_id: u64,
    pub timestamp: i64,
}

#[event]
pub struct WhitelistCapUpdated {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub recipient: Pubkey,
    pub whitelist_entry: Pubkey,
    pub max_per_tx: u64,
    pub timestamp: i64,
}

#[event]
pub struct PaymentReceiptClosed {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub receipt: Pubkey,
    pub invoice_hash: [u8; 32],
    pub lamports_reclaimed: u64,
    pub timestamp: i64,
}

#[event]
pub struct DailyWindowReset {
    pub vault_policy: Pubkey,
    pub owner: Pubkey,
    pub previous_spent: u64,
    pub timestamp: i64,
}


