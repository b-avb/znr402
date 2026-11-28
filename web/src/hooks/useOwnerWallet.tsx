"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { type Keypair, VersionedTransaction } from "@solana/web3.js";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useI18n } from "@/i18n";
import {
  activateSandboxOwnerKeypair,
  deactivateSandboxOwnerKeypair,
  loadActiveSandboxOwnerKeypair,
} from "@/lib/browser-signers";
import { formatLamportsToSol } from "@/lib/format";
import {
  DEFAULT_VAULT_NAME,
  computeVaultPreview,
  decodeSignedTransactionBase64,
  encodeTransactionBase64,
  tryParsePublicKey,
} from "@/lib/solana";
import { usePollarBridge } from "@/providers/PollarAuthBoundary";
import type {
  OwnerAuthSource,
  OwnerSessionContextValue,
  SignableSolanaTransaction,
} from "@/types/wallet";

const OwnerSessionContext = createContext<OwnerSessionContextValue | null>(
  null,
);

interface OwnerSessionProviderProps {
  readonly children: ReactNode;
}

export function OwnerSessionProvider({ children }: OwnerSessionProviderProps) {
  const { connection } = useConnection();
  const walletAdapter = useWallet();
  const pollar = usePollarBridge();
  const { locale, m } = useI18n();
  const ws = m.walletSession;

  const [vaultName, setVaultName] = useState<string>(DEFAULT_VAULT_NAME);
  const [sandboxKeypair, setSandboxKeypair] = useState<Keypair | null>(null);
  const [solBalanceLamports, setSolBalanceLamports] = useState<bigint | null>(
    null,
  );
  const [balanceLoading, setBalanceLoading] = useState<boolean>(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [isConnectModalOpen, setIsConnectModalOpen] = useState<boolean>(false);
  const [sandboxOverrideExternal, setSandboxOverrideExternal] =
    useState<boolean>(false);

  useEffect(() => {
    const stored = loadActiveSandboxOwnerKeypair();
    if (stored) {
      setSandboxKeypair(stored);
    }
  }, []);

  const pollarPublicKey = useMemo(
    () => tryParsePublicKey(pollar.solanaAddress),
    [pollar.solanaAddress],
  );

  const walletAdapterPublicKey = walletAdapter.publicKey ?? null;

  const resolvedIdentity = useMemo(() => {
    if (walletAdapter.connected && walletAdapterPublicKey) {
      const adapterName =
        walletAdapter.wallet?.adapter.name ?? ws.solanaWalletFallback;
      return {
        connected: true,
        verified: true,
        publicKey: walletAdapterPublicKey,
        address: walletAdapterPublicKey.toBase58(),
        authSource: "solana-wallet-adapter" as OwnerAuthSource,
        providerLabel: ws.browserSigner(adapterName),
        canSignAnchorTransactions: Boolean(walletAdapter.signTransaction),
      };
    }

    if (pollar.isAuthenticated && pollarPublicKey) {
      const isExternalPollar =
        pollar.solanaWalletInfo?.custody === "external";
      // If Pollar is in embedded mode (email/Google/passkey) and the operator
      // also linked a local Policy Co-Signer, keep Pollar authenticated for
      // native Pollar Solana sendPayment + Ramp while allowing Anchor tx signing.
      // If the user explicitly switched from external Pollar to Sandbox Signer,
      // honor the Sandbox Signer immediately even while Pollar logout settles.
      if (sandboxKeypair && (!isExternalPollar || sandboxOverrideExternal)) {
        return {
          connected: true,
          verified: true,
          publicKey: sandboxKeypair.publicKey,
          address: sandboxKeypair.publicKey.toBase58(),
          authSource: "devnet-sandbox" as OwnerAuthSource,
          providerLabel: isExternalPollar
            ? ws.sandboxOwner
            : `${ws.pollarEmbedded} + Signer`,
          canSignAnchorTransactions: true,
        };
      }
      return {
        connected: true,
        verified: pollar.verified,
        publicKey: pollarPublicKey,
        address: pollarPublicKey.toBase58(),
        authSource: (isExternalPollar
          ? "pollar-external"
          : "pollar-embedded") as OwnerAuthSource,
        providerLabel: isExternalPollar ? ws.pollarExternal : ws.pollarEmbedded,
        canSignAnchorTransactions:
          isExternalPollar && pollar.verified && pollar.getClient !== null,
      };
    }

    if (sandboxKeypair) {
      return {
        connected: true,
        verified: true,
        publicKey: sandboxKeypair.publicKey,
        address: sandboxKeypair.publicKey.toBase58(),
        authSource: "devnet-sandbox" as OwnerAuthSource,
        providerLabel: ws.sandboxOwner,
        canSignAnchorTransactions: true,
      };
    }

    return {
      connected: false,
      verified: false,
      publicKey: null,
      address: null,
      authSource: null,
      providerLabel: ws.disconnected,
      canSignAnchorTransactions: false,
    };
  }, [
    walletAdapter.connected,
    walletAdapter.wallet?.adapter.name,
    walletAdapter.signTransaction,
    walletAdapterPublicKey,
    pollar.isAuthenticated,
    pollar.verified,
    pollar.solanaWalletInfo,
    pollar.getClient,
    pollarPublicKey,
    sandboxKeypair,
    sandboxOverrideExternal,
    ws,
  ]);

  useEffect(() => {
    const activePk = resolvedIdentity.publicKey;
    if (!activePk) {
      setSolBalanceLamports(null);
      setBalanceLoading(false);
      setBalanceError(null);
      return;
    }

    let cancelled = false;
    setBalanceLoading(true);
    setBalanceError(null);

    connection
      .getBalance(activePk, "confirmed")
      .then((lamports) => {
        if (!cancelled) {
          setSolBalanceLamports(BigInt(lamports));
          setBalanceLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setBalanceError(
            err instanceof Error ? err.message : ws.rpcUnreachable,
          );
          setBalanceLoading(false);
        }
      });

    let subscriptionId: number | null = null;
    try {
      subscriptionId = connection.onAccountChange(
        activePk,
        (accountInfo) => {
          if (!cancelled) {
            setSolBalanceLamports(BigInt(accountInfo.lamports));
            setBalanceError(null);
          }
        },
        "confirmed",
      );
    } catch {
      // WebSocket subscription is best-effort; HTTP RPC balance fetch still works.
    }

    return () => {
      cancelled = true;
      if (subscriptionId !== null) {
        connection.removeAccountChangeListener(subscriptionId).catch(() => {
          // Ignore teardown errors on already-closed sockets.
        });
      }
    };
  }, [connection, resolvedIdentity.publicKey, ws.rpcUnreachable]);

  const vaultPreviewOutcome = useMemo(
    () =>
      computeVaultPreview(
        resolvedIdentity.publicKey,
        vaultName,
        PUBLIC_APP_CONFIG.aegisProgramId,
        locale,
      ),
    [resolvedIdentity.publicKey, vaultName, locale],
  );

  const refreshSolBalance = useCallback(async () => {
    const activePk = resolvedIdentity.publicKey;
    if (!activePk) {
      return;
    }
    try {
      const lamports = await connection.getBalance(activePk, "confirmed");
      setSolBalanceLamports(BigInt(lamports));
      setBalanceError(null);
    } catch (err: unknown) {
      setBalanceError(err instanceof Error ? err.message : ws.rpcUnreachable);
    }
  }, [connection, resolvedIdentity.publicKey, ws.rpcUnreachable]);

  const openConnectModal = useCallback(() => {
    setIsConnectModalOpen(true);
  }, []);

  const closeConnectModal = useCallback(() => {
    setIsConnectModalOpen(false);
  }, []);

  const openPollarLogin = useCallback(() => {
    setIsConnectModalOpen(false);
    setSandboxOverrideExternal(false);
    deactivateSandboxOwnerKeypair();
    setSandboxKeypair(null);
    if (walletAdapter.connected) {
      Promise.resolve(walletAdapter.disconnect()).catch(() => {
        // Ignore adapter disconnect errors when switching to Pollar.
      });
    }
    pollar.openLoginModal();
  }, [walletAdapter, pollar]);

  const connectSandboxSigner = useCallback(() => {
    setIsConnectModalOpen(false);
    if (walletAdapter.connected) {
      Promise.resolve(walletAdapter.disconnect()).catch(() => {
        // Ignore adapter disconnect errors when switching to Sandbox Signer.
      });
    }
    if (
      pollar.isAuthenticated &&
      pollar.solanaWalletInfo?.custody === "external"
    ) {
      setSandboxOverrideExternal(true);
      pollar.logout();
    } else {
      setSandboxOverrideExternal(false);
    }
    const kp = activateSandboxOwnerKeypair();
    setSandboxKeypair(kp);
  }, [walletAdapter, pollar]);

  const openPollarRamp = useCallback(() => {
    pollar.openRampModal();
  }, [pollar]);

  const openPollarWalletBalance = useCallback(() => {
    pollar.openWalletBalanceModal();
  }, [pollar]);

  const disconnectAll = useCallback(async () => {
    setSandboxOverrideExternal(false);
    deactivateSandboxOwnerKeypair();
    setSandboxKeypair(null);
    const tasks: Promise<unknown>[] = [];
    if (walletAdapter.connected) {
      tasks.push(walletAdapter.disconnect());
    }
    if (pollar.isAuthenticated) {
      pollar.logout();
    }
    await Promise.allSettled(tasks);
  }, [walletAdapter, pollar]);

  const signOwnerTransaction = useCallback(
    async <T extends SignableSolanaTransaction>(transaction: T): Promise<T> => {
      if (walletAdapter.connected && walletAdapter.signTransaction) {
        return walletAdapter.signTransaction(transaction);
      }

      if (
        !sandboxOverrideExternal &&
        pollar.isAuthenticated &&
        pollar.verified &&
        pollar.solanaWalletInfo?.custody === "external" &&
        pollar.getClient
      ) {
        const unsignedBase64 = encodeTransactionBase64(transaction);
        const signedBase64 = await pollar
          .getClient()
          .signSolanaTransaction(unsignedBase64);
        return decodeSignedTransactionBase64(signedBase64, transaction);
      }

      if (sandboxKeypair) {
        if (transaction instanceof VersionedTransaction) {
          transaction.sign([sandboxKeypair]);
        } else {
          transaction.partialSign(sandboxKeypair);
        }
        return transaction;
      }

      if (
        pollar.isAuthenticated &&
        pollar.solanaWalletInfo?.custody === "internal"
      ) {
        throw new Error(ws.signingErrEmbedded);
      }

      throw new Error(ws.signingErrNone);
    },
    [
      walletAdapter,
      pollar,
      sandboxKeypair,
      sandboxOverrideExternal,
      ws.signingErrEmbedded,
      ws.signingErrNone,
    ],
  );

  const contextValue = useMemo<OwnerSessionContextValue>(
    () => ({
      connected: resolvedIdentity.connected,
      verified: resolvedIdentity.verified,
      connecting: walletAdapter.connecting,
      publicKey: resolvedIdentity.publicKey,
      address: resolvedIdentity.address,
      authSource: resolvedIdentity.authSource,
      providerLabel: resolvedIdentity.providerLabel,
      canSignAnchorTransactions: resolvedIdentity.canSignAnchorTransactions,
      solBalanceLamports,
      solBalanceFormatted: formatLamportsToSol(solBalanceLamports, 4),
      balanceLoading,
      balanceError,
      vaultName,
      vaultPreview: vaultPreviewOutcome.preview,
      vaultNameError: vaultPreviewOutcome.validationError,
      isPollarConfigured: PUBLIC_APP_CONFIG.isPollarApiKeyConfigured,
      isPollarReady: pollar.ready,
      isPollarAuthenticated: pollar.isAuthenticated,
      pollarSolanaAddress: pollar.solanaAddress,
      walletAdapterAddress: walletAdapterPublicKey?.toBase58() ?? null,
      storageDegraded: pollar.storageDegraded,
      isConnectModalOpen,
      setVaultName,
      openConnectModal,
      closeConnectModal,
      openPollarLogin,
      openPollarRamp,
      openPollarWalletBalance,
      openSolanaWalletModal: openConnectModal,
      connectSandboxSigner,
      refreshSolBalance,
      disconnectAll,
      signOwnerTransaction,
    }),
    [
      resolvedIdentity,
      walletAdapter.connecting,
      solBalanceLamports,
      balanceLoading,
      balanceError,
      vaultName,
      vaultPreviewOutcome,
      pollar.ready,
      pollar.isAuthenticated,
      pollar.solanaAddress,
      pollar.storageDegraded,
      walletAdapterPublicKey,
      isConnectModalOpen,
      openConnectModal,
      closeConnectModal,
      openPollarLogin,
      openPollarRamp,
      openPollarWalletBalance,
      connectSandboxSigner,
      refreshSolBalance,
      disconnectAll,
      signOwnerTransaction,
    ],
  );

  return (
    <OwnerSessionContext.Provider value={contextValue}>
      {children}
    </OwnerSessionContext.Provider>
  );
}

export function useOwnerWallet(): OwnerSessionContextValue {
  const ctx = useContext(OwnerSessionContext);
  if (!ctx) {
    throw new Error(
      "useOwnerWallet must be used inside <OwnerSessionProvider>.",
    );
  }
  return ctx;
}
