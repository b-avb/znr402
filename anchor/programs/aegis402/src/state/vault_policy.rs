use anchor_lang::prelude::*;

use crate::constants::{MAX_VAULT_NAME_LEN, MAX_WHITELIST_LEN, SECONDS_PER_DAY};
use crate::errors::AegisError;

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

    /// Ensures the vault is active and the caller matches the authorized `agent_signer`.
    pub fn assert_agent_active(&self, signer: &Pubkey) -> Result<()> {
        require!(!self.is_frozen, AegisError::VaultFrozen);
        require!(*signer == self.agent_signer, AegisError::UnauthorizedAgent);
        Ok(())
    }

    /// Validates per-tx cap, allowlist (via scalable PDA or legacy inline Vec),
    /// and 24-hour rolling spending cap, then updates spend accounting.
    pub fn validate_and_record_spend(
        &mut self,
        signer: &Pubkey,
        recipient: &Pubkey,
        has_whitelist_pda: bool,
        amount: u64,
        now: i64,
    ) -> Result<()> {
        self.assert_agent_active(signer)?;
        require!(amount <= self.max_per_tx, AegisError::ExceedsMaxPerTx);

        let is_whitelisted = has_whitelist_pda || self.whitelist.contains(recipient);
        require!(is_whitelisted, AegisError::RecipientNotWhitelisted);

        if now.saturating_sub(self.window_start_ts) >= SECONDS_PER_DAY {
            self.window_start_ts = now;
            self.spent_in_window = 0;
        }

        let updated_window_spend = self
            .spent_in_window
            .checked_add(amount)
            .ok_or(AegisError::MathOverflow)?;
        require!(
            updated_window_spend <= self.daily_cap,
            AegisError::ExceedsDailyCap
        );

        self.spent_in_window = updated_window_spend;
        self.record_settled(amount)
    }

    /// Increments cumulative settled volume with overflow protection.
    pub fn record_settled(&mut self, amount: u64) -> Result<()> {
        self.total_settled = self
            .total_settled
            .checked_add(amount)
            .ok_or(AegisError::MathOverflow)?;
        Ok(())
    }

    /// Validates and advances the sequential quarantine counter.
    pub fn advance_quarantine_count(&mut self, request_id: u64) -> Result<()> {
        let expected_request_id = self
            .quarantine_count
            .checked_add(1)
            .ok_or(AegisError::MathOverflow)?;
        require!(
            request_id == expected_request_id,
            AegisError::InvalidQuarantineRequestId
        );
        self.quarantine_count = expected_request_id;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_policy(agent: Pubkey, merchant: Pubkey) -> VaultPolicy {
        VaultPolicy {
            owner: Pubkey::new_unique(),
            agent_signer: agent,
            token_mint: Pubkey::new_unique(),
            vault_token_account: Pubkey::new_unique(),
            vault_name: "test-vault".to_string(),
            max_per_tx: 5_000_000,
            daily_cap: 12_000_000,
            spent_in_window: 0,
            window_start_ts: 1_000,
            is_frozen: false,
            whitelist: vec![merchant],
            total_settled: 0,
            quarantine_count: 0,
            policy_bump: 255,
            authority_bump: 254,
        }
    }

    #[test]
    fn rolling_window_resets_after_24h() {
        let agent = Pubkey::new_unique();
        let merchant = Pubkey::new_unique();
        let mut policy = sample_policy(agent, merchant);

        policy
            .validate_and_record_spend(&agent, &merchant, false, 5_000_000, 1_100)
            .unwrap();
        policy
            .validate_and_record_spend(&agent, &merchant, false, 5_000_000, 1_200)
            .unwrap();
        assert_eq!(policy.spent_in_window, 10_000_000);

        // Next 3M exceeds 12M daily cap inside same window
        let err = policy.validate_and_record_spend(&agent, &merchant, false, 3_000_000, 1_300);
        assert!(err.is_err());

        // After 24h, window resets and spend succeeds
        let next_day = 1_000 + SECONDS_PER_DAY;
        policy
            .validate_and_record_spend(&agent, &merchant, false, 5_000_000, next_day)
            .unwrap();
        assert_eq!(policy.window_start_ts, next_day);
        assert_eq!(policy.spent_in_window, 5_000_000);
        assert_eq!(policy.total_settled, 15_000_000);
    }

    #[test]
    fn whitelist_pda_allows_unlisted_vec_recipient() {
        let agent = Pubkey::new_unique();
        let merchant = Pubkey::new_unique();
        let pda_merchant = Pubkey::new_unique();
        let mut policy = sample_policy(agent, merchant);

        // Without PDA flag -> rejected
        assert!(policy
            .validate_and_record_spend(&agent, &pda_merchant, false, 1_000_000, 1_050)
            .is_err());

        // With PDA flag -> accepted
        policy
            .validate_and_record_spend(&agent, &pda_merchant, true, 1_000_000, 1_050)
            .unwrap();
        assert_eq!(policy.total_settled, 1_000_000);
    }

    #[test]
    fn frozen_vault_blocks_spend() {
        let agent = Pubkey::new_unique();
        let merchant = Pubkey::new_unique();
        let mut policy = sample_policy(agent, merchant);
        policy.is_frozen = true;

        assert!(policy
            .validate_and_record_spend(&agent, &merchant, true, 1_000_000, 1_050)
            .is_err());
    }
}
