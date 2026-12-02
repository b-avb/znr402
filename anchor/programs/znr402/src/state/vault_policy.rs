use anchor_lang::prelude::*;

use crate::constants::{MAX_VAULT_NAME_LEN, MAX_WHITELIST_LEN, SECONDS_PER_DAY};
use crate::errors::ZnrError;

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
        require!(!self.is_frozen, ZnrError::VaultFrozen);
        require!(*signer == self.agent_signer, ZnrError::UnauthorizedAgent);
        Ok(())
    }

    /// Validates per-tx cap, allowlist (via scalable PDA or legacy inline Vec),
    /// optional per-merchant spending cap (`ExceedsMerchantCap`), and 24-hour
    /// inactivity-clamped spending cap (resets only when
    /// `now.saturating_sub(window_start_ts) > SECONDS_PER_DAY`, and updates
    /// `window_start_ts = now` on every valid spend so no 24-hour span can exceed `daily_cap`).
    pub fn validate_and_record_spend(
        &mut self,
        signer: &Pubkey,
        recipient: &Pubkey,
        has_whitelist_pda: bool,
        merchant_max_per_tx: u64,
        amount: u64,
        now: i64,
    ) -> Result<()> {
        self.assert_agent_active(signer)?;
        require!(amount <= self.max_per_tx, ZnrError::ExceedsMaxPerTx);

        let is_whitelisted = has_whitelist_pda || self.whitelist.contains(recipient);
        require!(is_whitelisted, ZnrError::RecipientNotWhitelisted);

        if merchant_max_per_tx > 0 {
            require!(amount <= merchant_max_per_tx, ZnrError::ExceedsMerchantCap);
        }

        if now.saturating_sub(self.window_start_ts) > SECONDS_PER_DAY {
            self.spent_in_window = 0;
        }

        let updated_window_spend = self
            .spent_in_window
            .checked_add(amount)
            .ok_or(ZnrError::MathOverflow)?;
        require!(
            updated_window_spend <= self.daily_cap,
            ZnrError::ExceedsDailyCap
        );

        self.spent_in_window = updated_window_spend;
        self.window_start_ts = now;
        self.record_settled(amount)
    }

    /// Resets the 24-hour rolling spend counter and sets `window_start_ts = now`.
    /// Returns the previous `spent_in_window` value for audit emission.
    pub fn reset_window(&mut self, now: i64) -> u64 {
        let prev = self.spent_in_window;
        self.spent_in_window = 0;
        self.window_start_ts = now;
        prev
    }

    /// Increments cumulative settled volume with overflow protection.
    pub fn record_settled(&mut self, amount: u64) -> Result<()> {
        self.total_settled = self
            .total_settled
            .checked_add(amount)
            .ok_or(ZnrError::MathOverflow)?;
        Ok(())
    }

    /// Validates and advances the sequential quarantine counter.
    pub fn advance_quarantine_count(&mut self, request_id: u64) -> Result<()> {
        let expected_request_id = self
            .quarantine_count
            .checked_add(1)
            .ok_or(ZnrError::MathOverflow)?;
        require!(
            request_id == expected_request_id,
            ZnrError::InvalidQuarantineRequestId
        );
        self.quarantine_count = expected_request_id;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::SEED_VAULT_AUTHORITY;
    use crate::state::{PaymentReceipt, QuarantineRequest, WhitelistEntry};
    use crate::utils::{derive_vault_authority, validate_policy_inputs};
    use anchor_lang::{AccountDeserialize, AccountSerialize, Discriminator};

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
    fn account_space_and_discriminator_invariants_hold() {
        assert_eq!(VaultPolicy::SPACE, 739);
        assert_eq!(PaymentReceipt::SPACE, 317);
        assert_eq!(QuarantineRequest::SPACE, 270);
        assert_eq!(WhitelistEntry::LEGACY_SPACE, 81);
        assert_eq!(WhitelistEntry::SPACE, 89);
        assert_eq!(
            VaultPolicy::DISCRIMINATOR,
            [114, 95, 33, 99, 228, 82, 116, 98]
        );
        assert_eq!(
            PaymentReceipt::DISCRIMINATOR,
            [168, 198, 209, 4, 60, 235, 126, 109]
        );
        assert_eq!(
            QuarantineRequest::DISCRIMINATOR,
            [94, 232, 49, 38, 159, 63, 243, 125]
        );
        assert_eq!(
            WhitelistEntry::DISCRIMINATOR,
            [51, 70, 173, 81, 219, 192, 234, 62]
        );
    }

    #[test]
    fn rolling_window_resets_only_after_strictly_more_than_24h_idle() {
        let agent = Pubkey::new_unique();
        let merchant = Pubkey::new_unique();
        let mut policy = sample_policy(agent, merchant);

        policy
            .validate_and_record_spend(&agent, &merchant, false, 0, 5_000_000, 1_100)
            .unwrap();
        assert_eq!(policy.window_start_ts, 1_100);

        policy
            .validate_and_record_spend(&agent, &merchant, false, 0, 5_000_000, 1_200)
            .unwrap();
        assert_eq!(policy.window_start_ts, 1_200);
        assert_eq!(policy.spent_in_window, 10_000_000);

        // Next 3M exceeds 12M daily cap inside active window, without mutating window_start_ts
        let err = policy.validate_and_record_spend(&agent, &merchant, false, 0, 3_000_000, 1_300);
        assert_eq!(err, Err(error!(ZnrError::ExceedsDailyCap)));
        assert_eq!(policy.window_start_ts, 1_200);

        // Negative clock skew (now < window_start_ts) does not reset the window
        assert!(policy
            .validate_and_record_spend(&agent, &merchant, false, 0, 3_000_000, 900)
            .is_err());

        // Exact 24h boundary (elapsed == SECONDS_PER_DAY) does NOT reset yet
        let exact_boundary = 1_200 + SECONDS_PER_DAY;
        assert_eq!(
            policy.validate_and_record_spend(
                &agent,
                &merchant,
                false,
                0,
                3_000_000,
                exact_boundary
            ),
            Err(error!(ZnrError::ExceedsDailyCap))
        );

        // Strictly > 24h after last valid payment resets counter and succeeds
        let after_idle_24h = 1_200 + SECONDS_PER_DAY + 1;
        policy
            .validate_and_record_spend(&agent, &merchant, false, 0, 5_000_000, after_idle_24h)
            .unwrap();
        assert_eq!(policy.window_start_ts, after_idle_24h);
        assert_eq!(policy.spent_in_window, 5_000_000);
        assert_eq!(policy.total_settled, 15_000_000);
    }

    #[test]
    fn boundary_burst_just_before_24h_of_first_payment_fails_with_6009() {
        let agent = Pubkey::new_unique();
        let merchant = Pubkey::new_unique();
        let mut policy = sample_policy(agent, merchant);

        // 1. Initial small payment at t0 = 1_000 (2.00 dUSDC of 12.00 dUSDC cap)
        let t0 = 1_000;
        policy
            .validate_and_record_spend(&agent, &merchant, false, 0, 2_000_000, t0)
            .unwrap();
        assert_eq!(policy.window_start_ts, t0);
        assert_eq!(policy.spent_in_window, 2_000_000);

        // 2. Spend almost the entire remaining cap right before 24h from t0 elapses
        let just_before_1 = t0 + SECONDS_PER_DAY - 10;
        let just_before_2 = t0 + SECONDS_PER_DAY - 5;
        policy
            .validate_and_record_spend(&agent, &merchant, false, 0, 5_000_000, just_before_1)
            .unwrap();
        policy
            .validate_and_record_spend(&agent, &merchant, false, 0, 4_500_000, just_before_2)
            .unwrap();
        assert_eq!(policy.spent_in_window, 11_500_000);
        assert_eq!(policy.window_start_ts, just_before_2);

        // 3. Advance clock a few seconds past t0 + 24h (10 seconds after just_before_2)
        // Next 1.00 dUSDC payment MUST fail with ExceedsDailyCap (6009)
        let shortly_after_first_24h = t0 + SECONDS_PER_DAY + 5;
        let err = policy.validate_and_record_spend(
            &agent,
            &merchant,
            false,
            0,
            1_000_000,
            shortly_after_first_24h,
        );
        assert_eq!(err, Err(error!(ZnrError::ExceedsDailyCap)));
        assert_eq!(policy.spent_in_window, 11_500_000);
        assert_eq!(policy.window_start_ts, just_before_2);
    }

    #[test]
    fn whitelist_pda_and_inline_revocation_sync() {
        let agent = Pubkey::new_unique();
        let merchant = Pubkey::new_unique();
        let pda_merchant = Pubkey::new_unique();
        let mut policy = sample_policy(agent, merchant);

        // Without PDA flag -> rejected
        assert!(policy
            .validate_and_record_spend(&agent, &pda_merchant, false, 0, 1_000_000, 1_050)
            .is_err());

        // With PDA flag -> accepted
        policy
            .validate_and_record_spend(&agent, &pda_merchant, true, 0, 1_000_000, 1_050)
            .unwrap();
        assert_eq!(policy.total_settled, 1_000_000);

        // R1-C2: purging removed recipient from inline whitelist blocks fallback payment
        policy.whitelist.retain(|pk| *pk != merchant);
        assert!(policy
            .validate_and_record_spend(&agent, &merchant, false, 0, 1_000_000, 1_060)
            .is_err());
    }

    #[test]
    fn per_merchant_cap_clamps_price_creep_and_reset_window_restores_budget() {
        let agent = Pubkey::new_unique();
        let merchant = Pubkey::new_unique();
        let mut policy = sample_policy(agent, merchant);
        policy.whitelist.clear();

        // Allowlisted via PDA with $0.50 (500_000) sub-cap, while vault max_per_tx is $5.00
        let creep_err = policy.validate_and_record_spend(
            &agent,
            &merchant,
            true,
            500_000,
            3_500_000,
            1_100,
        );
        assert_eq!(creep_err, Err(error!(ZnrError::ExceedsMerchantCap)));
        assert_eq!(policy.spent_in_window, 0);

        // Compliant $0.25 spend succeeds
        policy
            .validate_and_record_spend(&agent, &merchant, true, 500_000, 250_000, 1_110)
            .unwrap();
        assert_eq!(policy.spent_in_window, 250_000);

        // Owner resets daily window explicitly
        let prev = policy.reset_window(1_200);
        assert_eq!(prev, 250_000);
        assert_eq!(policy.spent_in_window, 0);
        assert_eq!(policy.window_start_ts, 1_200);
    }

    #[test]
    fn frozen_vault_blocks_spend() {
        let agent = Pubkey::new_unique();
        let merchant = Pubkey::new_unique();
        let mut policy = sample_policy(agent, merchant);
        policy.is_frozen = true;

        assert!(policy
            .validate_and_record_spend(&agent, &merchant, true, 0, 1_000_000, 1_050)
            .is_err());
    }

    #[test]
    fn validate_policy_inputs_enforces_r1_c5_and_r1_c5a() {
        let owner = Pubkey::new_unique();
        let agent = Pubkey::new_unique();
        let policy_key = Pubkey::new_unique();
        let (vault_authority, bump) =
            Pubkey::find_program_address(&[SEED_VAULT_AUTHORITY, policy_key.as_ref()], &crate::ID);
        assert_eq!(derive_vault_authority(&policy_key, bump), vault_authority);

        let merchant = Pubkey::new_unique();
        assert!(
            validate_policy_inputs(owner, agent, policy_key, vault_authority, &[merchant]).is_ok()
        );

        // R1-C5: agent_signer == owner or Pubkey::default() rejected
        assert!(
            validate_policy_inputs(owner, owner, policy_key, vault_authority, &[merchant]).is_err()
        );
        assert!(validate_policy_inputs(
            owner,
            Pubkey::default(),
            policy_key,
            vault_authority,
            &[merchant]
        )
        .is_err());

        // R1-C5a: vault_authority or vault_policy in whitelist rejected
        assert!(validate_policy_inputs(
            owner,
            agent,
            policy_key,
            vault_authority,
            &[merchant, vault_authority]
        )
        .is_err());
        assert!(validate_policy_inputs(
            owner,
            agent,
            policy_key,
            vault_authority,
            &[policy_key]
        )
        .is_err());
    }

    #[test]
    fn payment_receipt_manual_serialization_roundtrips_cleanly() {
        let receipt = PaymentReceipt {
            vault_policy: Pubkey::new_unique(),
            agent_signer: Pubkey::new_unique(),
            recipient: Pubkey::new_unique(),
            token_mint: Pubkey::new_unique(),
            amount: 15_000_000,
            invoice_hash: [42u8; 32],
            resource_uri: "quarantine:7".to_string(),
            paid_at: 1_700_000_123,
            bump: 251,
        };

        let mut buf = vec![0u8; PaymentReceipt::SPACE];
        {
            let mut writer: &mut [u8] = &mut buf;
            receipt.try_serialize(&mut writer).unwrap();
        }
        assert_eq!(&buf[..8], &PaymentReceipt::DISCRIMINATOR);

        let mut reader: &[u8] = &buf;
        let decoded = PaymentReceipt::try_deserialize(&mut reader).unwrap();
        assert_eq!(decoded.vault_policy, receipt.vault_policy);
        assert_eq!(decoded.agent_signer, receipt.agent_signer);
        assert_eq!(decoded.recipient, receipt.recipient);
        assert_eq!(decoded.token_mint, receipt.token_mint);
        assert_eq!(decoded.amount, receipt.amount);
        assert_eq!(decoded.invoice_hash, receipt.invoice_hash);
        assert_eq!(decoded.resource_uri, "quarantine:7");
        assert_eq!(decoded.paid_at, receipt.paid_at);
        assert_eq!(decoded.bump, receipt.bump);
    }
}
