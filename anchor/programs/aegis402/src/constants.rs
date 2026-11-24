pub const MAX_VAULT_NAME_LEN: usize = 32;
pub const MAX_WHITELIST_LEN: usize = 16;
pub const MAX_URI_LEN: usize = 128;
pub const MAX_REASON_LEN: usize = 128;
pub const SECONDS_PER_DAY: i64 = 86_400;

pub const SEED_VAULT_POLICY: &[u8] = b"vault_policy";
pub const SEED_VAULT_AUTHORITY: &[u8] = b"vault_authority";
pub const SEED_VAULT_TOKENS: &[u8] = b"vault_tokens";
pub const SEED_X402_RECEIPT: &[u8] = b"x402_receipt";
pub const SEED_QUARANTINE: &[u8] = b"quarantine";
pub const SEED_WHITELIST: &[u8] = b"whitelist";
