use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;
pub mod utils;

pub use constants::*;
pub use errors::*;
pub use events::*;
pub use instructions::*;
pub use state::*;

declare_id!("3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB");

#[program]
pub mod znr402 {
    use super::*;

    pub fn initialize_vault(
        ctx: Context<InitializeVault>,
        vault_name: String,
        agent_signer: Pubkey,
        max_per_tx: u64,
        daily_cap: u64,
        initial_whitelist: Vec<Pubkey>,
    ) -> Result<()> {
        instructions::initialize_vault::handler(
            ctx,
            vault_name,
            agent_signer,
            max_per_tx,
            daily_cap,
            initial_whitelist,
        )
    }

    pub fn update_policy(
        ctx: Context<OwnerManageVault>,
        new_agent_signer: Pubkey,
        new_max_per_tx: u64,
        new_daily_cap: u64,
        new_whitelist: Vec<Pubkey>,
    ) -> Result<()> {
        instructions::manage_vault::update_policy_handler(
            ctx,
            new_agent_signer,
            new_max_per_tx,
            new_daily_cap,
            new_whitelist,
        )
    }

    pub fn set_freeze(ctx: Context<OwnerManageVault>, is_frozen: bool) -> Result<()> {
        instructions::manage_vault::set_freeze_handler(ctx, is_frozen)
    }

    pub fn execute_x402_payment<'info>(
        ctx: Context<'_, '_, 'info, 'info, ExecuteX402Payment<'info>>,
        amount: u64,
        invoice_hash: [u8; 32],
        resource_uri: String,
    ) -> Result<()> {
        instructions::execute_x402_payment::handler(ctx, amount, invoice_hash, resource_uri)
    }

    pub fn create_quarantine_request(
        ctx: Context<CreateQuarantineRequest>,
        request_id: u64,
        amount: u64,
        invoice_hash: [u8; 32],
        reason: String,
    ) -> Result<()> {
        instructions::create_quarantine::handler(ctx, request_id, amount, invoice_hash, reason)
    }

    pub fn resolve_quarantine<'info>(
        ctx: Context<'_, '_, 'info, 'info, ResolveQuarantine<'info>>,
        approve: bool,
        freeze_agent_on_reject: bool,
    ) -> Result<()> {
        instructions::resolve_quarantine::handler(ctx, approve, freeze_agent_on_reject)
    }

    pub fn withdraw_owner<'info>(
        ctx: Context<'_, '_, 'info, 'info, WithdrawOwner<'info>>,
        amount: u64,
    ) -> Result<()> {
        instructions::withdraw_owner::handler(ctx, amount)
    }

    pub fn add_whitelist_entry(ctx: Context<AddWhitelistEntry>, recipient: Pubkey) -> Result<()> {
        instructions::whitelist::add_handler(ctx, recipient)
    }

    pub fn upsert_whitelist_cap(
        ctx: Context<UpsertWhitelistCap>,
        recipient: Pubkey,
        max_per_tx: u64,
    ) -> Result<()> {
        instructions::whitelist::upsert_cap_handler(ctx, recipient, max_per_tx)
    }

    pub fn remove_whitelist_entry(ctx: Context<RemoveWhitelistEntry>) -> Result<()> {
        instructions::whitelist::remove_handler(ctx)
    }

    pub fn close_quarantine(ctx: Context<CloseQuarantine>) -> Result<()> {
        instructions::close_quarantine::handler(ctx)
    }

    pub fn close_payment_receipt(ctx: Context<ClosePaymentReceipt>) -> Result<()> {
        instructions::close_payment_receipt::handler(ctx)
    }

    pub fn reset_daily_window(ctx: Context<OwnerManageVault>) -> Result<()> {
        instructions::manage_vault::reset_daily_window_handler(ctx)
    }
}

