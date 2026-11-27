"use client";

import { AddressRow } from "@/components/ui/AddressRow";
import { Button } from "@/components/ui/Button";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { utf8ByteLength } from "@/lib/format";

export function AddressesView() {
  const { m } = useI18n();
  const a = m.addresses;
  const {
    connected,
    vaultName,
    vaultPreview,
    vaultNameError,
    setVaultName,
    openConnectModal,
  } = useOwnerWallet();

  const { faucetMeta } = useVaultControl();

  const byteCount = utf8ByteLength(vaultName);

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div>
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
          {a.title}
        </h1>
        <p className="mt-1 text-[13px] text-zinc-400">{a.subtitle}</p>
      </div>

      {!connected ? (
        <div className="mt-8 flex items-center justify-between gap-4 border-y border-white/[0.06] py-5">
          <span className="text-[13px] text-zinc-400">
            {a.disconnectedPrompt}
          </span>
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            {m.common.connectWallet}
          </Button>
        </div>
      ) : (
        <div className="mt-8 border-t border-white/[0.06]">
          <div className="flex flex-col gap-2 border-b border-white/[0.06] py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <label
                htmlFor="addresses-vault-id"
                className="text-[13px] font-medium text-zinc-200"
              >
                {a.vaultIdentifier}
              </label>
              <div className="text-[12px] text-zinc-500">
                {a.bytesCount(byteCount)}
              </div>
            </div>

            <input
              id="addresses-vault-id"
              type="text"
              value={vaultName}
              onChange={(event) => setVaultName(event.target.value)}
              placeholder="prod-agent-01"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={Boolean(vaultNameError)}
              className="h-8 w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 font-mono text-[13px] text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none sm:w-56"
            />
          </div>

          {vaultNameError ? (
            <div
              role="alert"
              className="border-b border-white/[0.06] py-3 text-[12px] text-rose-400"
            >
              {vaultNameError}
            </div>
          ) : null}
        </div>
      )}

      <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
        {connected && vaultPreview ? (
          <>
            <AddressRow
              label={a.custodyAuthorityLabel}
              meta={a.custodyAuthorityMeta}
              address={vaultPreview.vaultAuthority}
              showFullOnDesktop
            />
            <AddressRow
              label={a.policyAccountLabel}
              meta={a.policyAccountMeta}
              address={vaultPreview.vaultPolicy}
              showFullOnDesktop
            />
            <AddressRow
              label={a.tokenVaultLabel}
              meta={a.tokenVaultMeta}
              address={vaultPreview.vaultTokenAccount}
              showFullOnDesktop
            />
          </>
        ) : null}

        {faucetMeta.dusdcMint ? (
          <AddressRow
            label={a.dusdcMintLabel}
            meta={a.dusdcMintMeta}
            address={faucetMeta.dusdcMint}
            showFullOnDesktop
          />
        ) : null}

        <AddressRow
          label={a.programLabel}
          meta={a.programMeta}
          address={PUBLIC_APP_CONFIG.aegisProgramIdBase58}
          showFullOnDesktop
        />
      </div>
    </div>
  );
}
