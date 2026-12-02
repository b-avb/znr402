use anchor_lang::prelude::*;

#[error_code]
pub enum ZnrError {
    #[msg("Vault name must be between 1 and 32 bytes.")]
    InvalidVaultName,
    #[msg("Spending limits must be positive and daily_cap >= max_per_tx.")]
    InvalidLimitConfiguration,
    #[msg("Recipient allowlist exceeds maximum capacity (16).")]
    WhitelistTooLarge,
    #[msg("Vault is currently frozen by owner emergency kill-switch.")]
    VaultFrozen,
    #[msg("Signer does not match the authorized agent session key.")]
    UnauthorizedAgent,
    #[msg("Signer does not match the isolated human vault owner.")]
    UnauthorizedOwner,
    #[msg("Transfer amount must be greater than zero.")]
    InvalidAmount,
    #[msg("Blocked by ZNR402: amount exceeds per-transaction cap.")]
    ExceedsMaxPerTx,
    #[msg("Blocked by ZNR402: recipient is not in the vault allowlist.")]
    RecipientNotWhitelisted,
    #[msg("Blocked by ZNR402: transfer exceeds 24-hour rolling spending cap.")]
    ExceedsDailyCap,
    #[msg("Arithmetic overflow in vault accounting.")]
    MathOverflow,
    #[msg("Provided token account does not match the vault's PDA token account.")]
    InvalidVaultTokenAccount,
    #[msg("Token mint does not match vault policy mint.")]
    MintMismatch,
    #[msg("Destination token account owner does not match recipient.")]
    DestinationOwnerMismatch,
    #[msg("Resource URI exceeds 128 bytes.")]
    UriTooLong,
    #[msg("Quarantine reason exceeds 128 bytes.")]
    ReasonTooLong,
    #[msg("Quarantine request does not belong to this vault policy.")]
    QuarantineVaultMismatch,
    #[msg("Quarantine request has already been resolved.")]
    QuarantineAlreadyResolved,
    #[msg("Destination token account cannot be the vault token account.")]
    SelfTransferNotAllowed,
    #[msg("Agent signer cannot be the default pubkey.")]
    InvalidAgentSigner,
    #[msg("Whitelist entry cannot be the default pubkey.")]
    InvalidWhitelistEntry,
    #[msg("Whitelist cannot contain duplicate addresses.")]
    DuplicateWhitelistEntry,
    #[msg("Provided destination account is not an initialized SPL token account.")]
    InvalidTokenAccount,
    #[msg("Destination token account is not owned by the SPL Token program.")]
    InvalidTokenAccountOwner,
    #[msg("Quarantine request_id must equal vault_policy.quarantine_count + 1.")]
    InvalidQuarantineRequestId,
    #[msg("Quarantine request must be resolved before it can be closed.")]
    QuarantineNotResolved,
    #[msg("Whitelist entry does not belong to this vault policy.")]
    WhitelistVaultMismatch,
    #[msg("Invoice hash has already been settled with an on-chain PaymentReceipt.")]
    InvoiceAlreadySettled,
    #[msg("Quarantine reason cannot be empty or whitespace-only.")]
    InvalidQuarantineReason,
    #[msg("Blocked by ZNR402: amount exceeds per-merchant spending cap.")]
    ExceedsMerchantCap,
    #[msg("Payment receipt does not belong to this vault policy.")]
    ReceiptVaultMismatch,
    #[msg("Provided whitelist entry account is invalid or corrupted.")]
    InvalidWhitelistAccount,
    #[msg("Token-2022 transfers require the vault token_mint account in remaining_accounts.")]
    MissingTokenMint,
}


