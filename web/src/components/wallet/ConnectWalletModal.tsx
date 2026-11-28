"use client";

import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useWallet, type Wallet } from "@solana/wallet-adapter-react";
import {
  ArrowRight,
  ArrowUpRight,
  KeyRound,
  Sparkles,
  Wallet as WalletIcon,
  X,
} from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useI18n } from "@/i18n";

function sanitizeWalletInstallUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function ConnectWalletModal() {
  const {
    isConnectModalOpen,
    closeConnectModal,
    openPollarLogin,
    connectSandboxSigner,
    isPollarReady,
    storageDegraded,
  } = useOwnerWallet();
  const { m } = useI18n();

  const {
    wallets,
    wallet: activeWallet,
    select,
    connect,
    connecting,
  } = useWallet();

  const [pendingWalletName, setPendingWalletName] = useState<string | null>(
    null,
  );
  const [walletError, setWalletError] = useState<string | null>(null);
  const [installUrl, setInstallUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isConnectModalOpen) {
      setPendingWalletName(null);
      setWalletError(null);
      setInstallUrl(null);
    }
  }, [isConnectModalOpen]);

  const executeConnect = useCallback(async () => {
    try {
      await connect();
      closeConnectModal();
    } catch (err: unknown) {
      setWalletError(
        err instanceof Error ? err.message : m.walletModal.cancelledOrRejected,
      );
      setInstallUrl(null);
    }
  }, [connect, closeConnectModal, m.walletModal.cancelledOrRejected]);

  useEffect(() => {
    if (!isConnectModalOpen || !pendingWalletName) {
      return;
    }
    if (activeWallet?.adapter.name !== pendingWalletName) {
      return;
    }
    setPendingWalletName(null);
    void executeConnect();
  }, [isConnectModalOpen, pendingWalletName, activeWallet, executeConnect]);

  const handleWalletSelect = async (walletItem: Wallet) => {
    setWalletError(null);
    setInstallUrl(null);

    const isReady =
      walletItem.readyState === WalletReadyState.Installed ||
      walletItem.readyState === WalletReadyState.Loadable;

    if (!isReady) {
      setWalletError(
        m.walletModal.extensionNotInstalled(walletItem.adapter.name),
      );
      setInstallUrl(sanitizeWalletInstallUrl(walletItem.adapter.url));
      return;
    }

    const alreadySelected =
      activeWallet?.adapter.name === walletItem.adapter.name;
    select(walletItem.adapter.name);

    if (alreadySelected) {
      await executeConnect();
    } else {
      setPendingWalletName(walletItem.adapter.name);
    }
  };

  return (
    <Modal
      open={isConnectModalOpen}
      onClose={closeConnectModal}
      titleId="connect-wallet-title"
    >
      <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3.5">
        <h2
          id="connect-wallet-title"
          className="text-[14px] font-medium text-zinc-100"
        >
          {m.walletModal.title}
        </h2>

        <button
          type="button"
          onClick={closeConnectModal}
          aria-label={m.walletModal.closeAria}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="divide-y divide-white/[0.06]">
        {storageDegraded ? (
          <div role="status" className="px-4 py-2.5 text-[12px] text-amber-300">
            {m.walletModal.storageDegraded}
          </div>
        ) : null}

        {walletError ? (
          <div role="alert" className="px-4 py-3 text-[12px] text-rose-400">
            <p>{walletError}</p>
            {installUrl ? (
              <a
                href={installUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1 font-medium text-zinc-200 underline"
              >
                <span>{m.walletModal.installExtension}</span>
                <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
              </a>
            ) : null}
          </div>
        ) : null}

        {/* Pollar Option */}
        <button
          type="button"
          onClick={openPollarLogin}
          className="group flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:bg-white/[0.05]"
        >
          <span className="flex min-w-0 items-center gap-3">
            <Sparkles
              className="h-4 w-4 shrink-0 text-zinc-300"
              aria-hidden="true"
            />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-zinc-100">
                {m.walletModal.continueWithPollar}
              </span>
              <span className="block text-[12px] text-zinc-500">
                {isPollarReady
                  ? m.walletModal.pollarReadySubtitle
                  : m.walletModal.pollarPreparingSubtitle}
              </span>
            </span>
          </span>

          <ArrowRight
            className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-200"
            aria-hidden="true"
          />
        </button>

        {/* Browser Wallet Rows */}
        {wallets.map((walletItem) => {
          const stateLabel =
            walletItem.readyState === WalletReadyState.Installed
              ? m.walletModal.stateInstalled
              : walletItem.readyState === WalletReadyState.Loadable
                ? m.walletModal.stateWebApp
                : m.walletModal.stateInstall;
          const hasDataIcon =
            typeof walletItem.adapter.icon === "string" &&
            walletItem.adapter.icon.startsWith("data:image/");

          return (
            <button
              key={walletItem.adapter.name}
              type="button"
              disabled={connecting}
              onClick={() => {
                void handleWalletSelect(walletItem);
              }}
              className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="flex min-w-0 items-center gap-3">
                {hasDataIcon ? (
                  <Image
                    src={walletItem.adapter.icon}
                    alt=""
                    width={18}
                    height={18}
                    unoptimized
                    className="h-[18px] w-[18px] shrink-0 rounded-sm"
                  />
                ) : (
                  <WalletIcon
                    className="h-4 w-4 shrink-0 text-zinc-400"
                    aria-hidden="true"
                  />
                )}
                <span className="truncate text-[13px] font-medium text-zinc-200">
                  {walletItem.adapter.name}
                </span>
              </span>

              <span className="text-[12px] text-zinc-500">{stateLabel}</span>
            </button>
          );
        })}

        {/* Zero-Extension Judge Sandbox Signer */}
        <button
          type="button"
          onClick={connectSandboxSigner}
          className="group flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:bg-white/[0.05]"
        >
          <span className="flex min-w-0 items-center gap-3">
            <KeyRound
              className="h-4 w-4 shrink-0 text-zinc-400"
              aria-hidden="true"
            />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-zinc-200">
                {m.walletModal.sandboxTitle}
              </span>
              <span className="block text-[12px] text-zinc-500">
                {m.walletModal.sandboxSubtitle}
              </span>
            </span>
          </span>

          <ArrowRight
            className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-200"
            aria-hidden="true"
          />
        </button>
      </div>

      <div className="border-t border-white/[0.06] px-4 py-2.5 text-[11px] text-zinc-500">
        {m.walletModal.footerNote}
      </div>
    </Modal>
  );
}
