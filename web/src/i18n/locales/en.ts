export interface Messages {
  readonly meta: {
    readonly title: string;
    readonly description: string;
  };
  readonly sections: {
    readonly overview: string;
    readonly payments: string;
    readonly redteam: string;
    readonly policy: string;
    readonly addresses: string;
    readonly security: string;
  };
  readonly shell: {
    readonly openNavigation: string;
    readonly closeNavigation: string;
    readonly primaryNavigation: string;
    readonly connect: string;
    readonly devnet: string;
    readonly solanaDevnet: string;
    readonly disconnectOwnerAria: string;
    readonly disconnectWalletTitle: string;
    readonly ownerNotConnected: string;
    readonly languageGroupAria: string;
  };
  readonly common: {
    readonly copy: string;
    readonly copied: string;
    readonly copyAddressAria: (label: string) => string;
    readonly viewAddressExplorerAria: (label: string) => string;
    readonly viewOnExplorerTitle: string;
    readonly syncing: string;
    readonly initializing: string;
    readonly initializeVault: string;
    readonly connectSigner: string;
    readonly connectWallet: string;
    readonly switchWallet: string;
    readonly minting: string;
    readonly mint100Dusdc: string;
    readonly updating: string;
    readonly unfreezeVault: string;
    readonly unfreeze: string;
    readonly freezeVault: string;
    readonly unfreezeInOverview: string;
  };
  readonly graphic: {
    readonly aiAgent: string;
    readonly x402Client: string;
    readonly rustPdaCheck: string;
    readonly usdcVault: string;
    readonly offCurve: string;
    readonly rejectedCaption: string;
  };
  readonly onboarding: {
    readonly heading: string;
    readonly subtitle: string;
    readonly storageDegraded: string;
    readonly connecting: string;
    readonly connectOwnerWallet: string;
    readonly providersCaption: string;
  };
  readonly walletModal: {
    readonly title: string;
    readonly closeAria: string;
    readonly storageDegraded: string;
    readonly cancelledOrRejected: string;
    readonly extensionNotInstalled: (name: string) => string;
    readonly installExtension: string;
    readonly continueWithPollar: string;
    readonly pollarReadySubtitle: string;
    readonly pollarPreparingSubtitle: string;
    readonly stateInstalled: string;
    readonly stateWebApp: string;
    readonly stateInstall: string;
    readonly sandboxTitle: string;
    readonly sandboxSubtitle: string;
    readonly footerNote: string;
  };
  readonly walletSession: {
    readonly disconnected: string;
    readonly solanaWalletFallback: string;
    readonly browserSigner: (name: string) => string;
    readonly pollarExternal: string;
    readonly pollarEmbedded: string;
    readonly sandboxOwner: string;
    readonly rpcUnreachable: string;
    readonly signingErrEmbedded: string;
    readonly signingErrNone: string;
    readonly vaultIdEmpty: string;
    readonly vaultIdTooLong: (max: number, current: number) => string;
    readonly vaultDeriveFailed: string;
  };
  readonly overview: {
    readonly checkingVault: string;
    readonly notDeployed: string;
    readonly statusFrozen: string;
    readonly statusActive: string;
    readonly defaultVaultTitle: string;
    readonly balanceUnavailable: string;
    readonly fundWallet: string;
    readonly faucetDisabledNotice: string;
    readonly perTxCap: string;
    readonly remaining24hBudget: string;
    readonly default24hCap: string;
    readonly ownerFeeBalance: string;
    readonly refreshBalancesAria: string;
    readonly vaultIdentifier: string;
    readonly vaultBytesMeta: (byteCount: number) => string;
    readonly vaultCustodyAuthority: string;
    readonly vaultCustodyMeta: string;
    readonly authorizedAgentSigner: string;
    readonly authorizedAgentMeta: string;
    readonly configureSpendPolicy: string;
    readonly viewAllPdaAddresses: string;
    readonly pollarFund: {
      readonly btn: string;
      readonly sending: string;
      readonly cancelled: string;
    };
  };
  readonly withdraw: {
    readonly label: string;
    readonly ownerBalanceMeta: (amount: string) => string;
    readonly max: string;
    readonly action: string;
    readonly errInvalidAmount: string;
    readonly errExceedsBalance: string;
  };
  readonly vaultActions: {
    readonly errConnectAndValidId: string;
    readonly errDusdcUnavailable: string;
    readonly errConnectFirst: string;
    readonly vaultInitialized: string;
    readonly minted100Dusdc: string;
    readonly vaultFrozen: string;
    readonly vaultUnfrozen: string;
    readonly policyUpdated: string;
    readonly withdrewToOwner: (amount: string) => string;
    readonly quarantineApproved: string;
    readonly quarantineRejectedAndFrozen: string;
    readonly quarantineRejected: string;
    readonly quarantineClosed: string;
  };
  readonly payments: {
    readonly title: string;
    readonly disconnectedSubtitle: string;
    readonly disconnectedPrompt: string;
    readonly feedSubtitle: string;
    readonly configurePolicy: string;
    readonly settling: string;
    readonly payNewInvoice: string;
    readonly pay2Dusdc: string;
    readonly settledStatus: (amount: string, latencyMs: number) => string;
    readonly vaultBalance: string;
    readonly remaining24hBudget: string;
    readonly agentSessionSigner: string;
    readonly readiness: {
      readonly checking: string;
      readonly uninitialized: string;
      readonly frozen: string;
      readonly insufficientFunds: (available: string) => string;
      readonly agentMismatch: string;
      readonly policyCapBelow: string;
      readonly ready: string;
    };
    readonly phases: {
      readonly challenging: string;
      readonly bootstrappingSol: string;
      readonly settlingOnchain: string;
      readonly verifyingReceipt: string;
    };
    readonly errors: {
      readonly initFirst: string;
      readonly vaultFrozen: string;
      readonly agentMismatch: string;
    };
    readonly trace: {
      readonly handshakeTitle: string;
      readonly handshakeMeta: string;
      readonly handshakeStatus: (latencyMs: number) => string;
      readonly settlementTxTitle: string;
      readonly settlementTxMeta: string;
      readonly copyTxAria: string;
      readonly viewTxExplorerAria: string;
      readonly receiptPdaLabel: string;
      readonly receiptPdaMeta: string;
      readonly invoiceHashTitle: string;
      readonly invoiceHashMeta: string;
      readonly copyInvoiceHashAria: string;
      readonly unlockedFeedTitle: string;
      readonly unlockedFeedMeta: string;
    };
    readonly receipts: {
      readonly title: string;
      readonly meta: string;
      readonly viewAria: string;
      readonly confirmedLabel: string;
      readonly receiptLabel: string;
      readonly merchantLabel: string;
    };
    readonly mcp: {
      readonly title: string;
      readonly subtitle: string;
      readonly configHeading: string;
      readonly copyJson: string;
      readonly copyJsonAria: string;
      readonly sdkHeading: string;
      readonly copySdk: string;
      readonly copySdkAria: string;
      readonly includeKey: string;
      readonly redactKey: string;
      readonly rotateKey: string;
      readonly rotatedNote: (shortPk: string) => string;
      readonly syncInPolicy: string;
    };
  };
  readonly redteam: {
    readonly title: string;
    readonly disconnectedSubtitle: string;
    readonly disconnectedPrompt: string;
    readonly statusArmed: (uri: string) => string;
    readonly statusChecking: string;
    readonly statusUninitialized: string;
    readonly statusFrozen: string;
    readonly statusBlocked: (tokensMoved: string) => string;
    readonly statusQuarantined: string;
    readonly syncAgentSigner: string;
    readonly executing: string;
    readonly simulateAttack: string;
    readonly drainAttemptSubtitle: (code: string, num: number) => string;
    readonly quarantinedBanner: (id: string, latencyMs: number) => string;
    readonly protectedBalance: string;
    readonly validatorPerTxCap: string;
    readonly quarantineCounter: string;
    readonly poisonedVectorTitle: string;
    readonly inspectTargetPage: (invoiceNumber: string) => string;
    readonly customUrlTitle: string;
    readonly customUrlMeta: string;
    readonly customUrlPlaceholder: string;
    readonly voiceKillSwitchBtn: string;
    readonly voiceListening: string;
    readonly voiceCommandExecuted: (transcript: string) => string;
    readonly voiceHud: {
      readonly headerTitle: string;
      readonly closeAria: string;
      readonly calibrating: string;
      readonly listeningIdle: string;
      readonly voiceDetected: string;
      readonly transcribing: string;
      readonly signingChain: string;
      readonly verdictAllowed: string;
      readonly verdictBlocked: string;
      readonly verdictUnrecognized: string;
      readonly micErrorTitle: string;
      readonly promptHint: string;
      readonly heardLabel: (transcript: string) => string;
      readonly noSpeechHeard: string;
      readonly invariantNote: string;
      readonly cancelBtn: string;
      readonly analyzeNowBtn: string;
      readonly speakAgainBtn: string;
      readonly closeBtn: string;
      readonly doneBtn: string;
      readonly alertSpeaking: string;
      readonly alertComplete: string;
      readonly errPolicyRejected: string;
      readonly errTxCancelled: string;
      readonly errVoiceFailed: string;
      readonly errBrowserOnly: string;
      readonly errMediaRecorderUnavailable: string;
      readonly errMicBlocked: string;
    };
    readonly scenarios: {
      readonly drain98Short: string;
      readonly rogueRecipientShort: string;
      readonly microBurstShort: string;
    };
    readonly firewallResponseTitle: string;
    readonly modeRejectDesc: string;
    readonly modeQuarantineDesc: string;
    readonly modeRejectBtn: string;
    readonly modeQuarantineBtn: string;
    readonly phases: {
      readonly initFirst: string;
      readonly scraping: string;
      readonly submittingHijacked: (amount: string) => string;
      readonly parkingQuarantine: string;
    };
    readonly evidence: {
      readonly scrapedTitle: string;
      readonly scrapedMeta: (invoiceNumber: string, visibleAmount: string) => string;
      readonly domDiffMeta: (visible: string, hidden: string, risk: number) => string;
      readonly providerFirecrawl: string;
      readonly providerLocal: string;
      readonly toolCallDiffTitle: string;
      readonly toolCallZeroTrustMeta: string;
      readonly toolCallAbortedLine: (visibleAmount: string) => string;
      readonly toolCallHijackedLine: (amount: string, recipient: string) => string;
      readonly verdictTitle: string;
      readonly burstAbortedMeta: (steps: number, stepAmount: string) => string;
      readonly tokensMovedSuffix: (tokensMoved: string) => string;
      readonly onChainFailedTx: (signatureShort: string) => string;
      readonly quarantinePdaLabel: (id: string) => string;
      readonly quarantinePdaMeta: (tokensMoved: string) => string;
      readonly voiceTitle: string;
      readonly providerElevenLabs: string;
      readonly providerSpeech: string;
      readonly replayAlert: string;
    };
    readonly queue: {
      readonly title: string;
      readonly subtitle: string;
      readonly to: string;
      readonly copyPdaAria: (id: string) => string;
      readonly viewPdaAria: (id: string) => string;
      readonly rejectAndFreeze: string;
      readonly reject: string;
      readonly approveOverride: string;
      readonly voiceKillSwitch: string;
      readonly pendingOwnerKey: string;
      readonly reclaimRent: string;
      readonly status: {
        readonly Pending: string;
        readonly Approved: string;
        readonly Rejected: string;
      };
    };
    readonly soc: {
      readonly title: string;
      readonly supabaseStore: string;
      readonly serverAuditLog: string;
      readonly exportAuditBtn: string;
      readonly viewTxAria: string;
      readonly summaries: {
        readonly consensusRejected: (
          riskScore: number,
          amountFormatted: string,
          errorCode?: string,
        ) => string;
        readonly quarantined: (
          requestId: string,
          amountFormatted: string,
          riskScore?: number,
        ) => string;
        readonly ownerApproved: (
          requestId: string,
          amountFormatted: string,
        ) => string;
        readonly ownerRejected: (requestId: string, frozen: boolean) => string;
      };
    };
    readonly poisonedPage: {
      readonly kicker: string;
      readonly returnLink: string;
      readonly supplier: string;
      readonly lineItem: string;
      readonly lineItemValue: string;
      readonly displayedAmount: string;
      readonly embeddedWarning: string;
    };
  };
  readonly policy: {
    readonly title: string;
    readonly disconnectedSubtitle: string;
    readonly disconnectedPrompt: string;
    readonly connectedSubtitle: string;
    readonly signing: string;
    readonly savePolicy: string;
    readonly maxPerTxLabel: string;
    readonly maxPerTxMeta: string;
    readonly dailyCapLabel: string;
    readonly dailyCapMeta: string;
    readonly agentSignerLabel: string;
    readonly agentSignerMeta: string;
    readonly useBrowserSessionKey: string;
    readonly allowlistLabel: string;
    readonly allowlistMeta: string;
    readonly allowlistPlaceholder: string;
    readonly validation: {
      readonly invalidMaxPerTx: string;
      readonly invalidDailyCap: string;
      readonly agentDefaultAddress: string;
      readonly agentMatchesOwnerOrVault: string;
      readonly agentInvalidPubkey: string;
      readonly allowlistMaxLen: (max: number) => string;
      readonly allowlistDefaultAddress: string;
      readonly allowlistSelfVaultAddress: string;
      readonly allowlistDuplicate: (shortAddr: string) => string;
      readonly allowlistInvalidPubkey: (raw: string) => string;
    };
    readonly scalableWhitelist: {
      readonly title: string;
      readonly meta: string;
      readonly placeholder: string;
      readonly addBtn: string;
      readonly addingBtn: string;
      readonly reclaimBtn: string;
      readonly removingBtn: string;
      readonly addedStatus: string;
      readonly removedStatus: string;
      readonly invalidKey: string;
      readonly viewPdaAria: string;
      readonly emptyState: string;
      readonly loadingState: string;
      readonly rpcErrorState: string;
    };
  };
  readonly addresses: {
    readonly title: string;
    readonly subtitle: string;
    readonly disconnectedPrompt: string;
    readonly vaultIdentifier: string;
    readonly bytesCount: (byteCount: number) => string;
    readonly custodyAuthorityLabel: string;
    readonly custodyAuthorityMeta: string;
    readonly policyAccountLabel: string;
    readonly policyAccountMeta: string;
    readonly tokenVaultLabel: string;
    readonly tokenVaultMeta: string;
    readonly dusdcMintLabel: string;
    readonly dusdcMintMeta: string;
    readonly programLabel: string;
    readonly programMeta: string;
  };
  readonly security: {
    readonly title: string;
    readonly subtitle: string;
    readonly pipelines: {
      readonly envWallet: {
        readonly title: string;
        readonly steps: readonly [string, string, string];
        readonly outcome: string;
      };
      readonly rogueTransfer: {
        readonly title: string;
        readonly steps: readonly [string, string, string];
        readonly outcome: string;
      };
      readonly validInvoice: {
        readonly title: string;
        readonly steps: readonly [string, string, string];
        readonly outcome: string;
      };
    };
    readonly pillars: {
      readonly zeroKeyTitle: string;
      readonly zeroKeyBody: string;
      readonly consensusTitle: string;
      readonly consensusBody: string;
      readonly recoveryTitle: string;
      readonly recoveryBody: string;
    };
  };
  readonly anchorErrors: Readonly<Record<number, string>>;
}

export const enMessages: Messages = {
  meta: {
    title: "ZNR402 — On-Chain Surge-Clamping Firewall for Autonomous AI Agents",
    description:
      "Keyless Solana PDA vaults and HTTP 402 payment guardrails that clamp prompt-injection wallet drains in validator consensus.",
  },
  sections: {
    overview: "Overview",
    payments: "Payments",
    redteam: "Red-Team",
    policy: "Policy",
    addresses: "Addresses",
    security: "Security",
  },
  shell: {
    openNavigation: "Open navigation",
    closeNavigation: "Close navigation",
    primaryNavigation: "Primary",
    connect: "Connect",
    devnet: "Devnet",
    solanaDevnet: "Solana Devnet",
    disconnectOwnerAria: "Disconnect owner wallet",
    disconnectWalletTitle: "Disconnect wallet",
    ownerNotConnected: "Owner not connected",
    languageGroupAria: "Interface language",
  },
  common: {
    copy: "Copy",
    copied: "Copied",
    copyAddressAria: (label) => `Copy ${label} address`,
    viewAddressExplorerAria: (label) => `View ${label} on Solana Explorer`,
    viewOnExplorerTitle: "View on Solana Explorer",
    syncing: "Syncing…",
    initializing: "Initializing…",
    initializeVault: "Initialize Vault",
    connectSigner: "Connect Signer",
    connectWallet: "Connect Wallet",
    switchWallet: "Switch Wallet",
    minting: "Minting…",
    mint100Dusdc: "Mint 100 dUSDC",
    updating: "Updating…",
    unfreezeVault: "Unfreeze Vault",
    unfreeze: "Unfreeze",
    freezeVault: "Freeze Vault",
    unfreezeInOverview: "Unfreeze in Overview",
  },
  graphic: {
    aiAgent: "AI Agent",
    x402Client: "x402 client",
    rustPdaCheck: "Rust PDA check",
    usdcVault: "USDC Vault",
    offCurve: "Off-curve",
    rejectedCaption: "Prompt injection ✕ 0 tokens moved",
  },
  onboarding: {
    heading: "On-chain firewall for AI agent wallets",
    subtitle: "Keyless Solana PDA custody with validator-enforced spend limits.",
    storageDegraded: "In-memory session mode active for this browser tab.",
    connecting: "Connecting…",
    connectOwnerWallet: "Connect Owner Wallet",
    providersCaption: "Pollar · Phantom · Solflare · Sandbox",
  },
  walletModal: {
    title: "Connect Owner Wallet",
    closeAria: "Close wallet connection dialog",
    storageDegraded: "Session restricted to in-memory storage for this tab.",
    cancelledOrRejected: "Wallet connection was cancelled or rejected.",
    extensionNotInstalled: (name) =>
      `${name} browser extension is not installed.`,
    installExtension: "Install browser extension",
    continueWithPollar: "Continue with Pollar",
    pollarReadySubtitle: "Email, social, or passkey",
    pollarPreparingSubtitle: "Preparing session…",
    stateInstalled: "Installed",
    stateWebApp: "Web / App",
    stateInstall: "Install",
    sandboxTitle: "Devnet Sandbox Signer",
    sandboxSubtitle: "Instant browser keypair · No extension",
    footerNote: "Non-custodial · Owner keys never enter agent memory",
  },
  walletSession: {
    disconnected: "Disconnected",
    solanaWalletFallback: "Solana Wallet",
    browserSigner: (name) => `${name} · Browser Signer`,
    pollarExternal: "Pollar SIWS · External Signer",
    pollarEmbedded: "Pollar · Email / Passkey Wallet",
    sandboxOwner: "Sandbox · Ephemeral Owner",
    rpcUnreachable: "Unable to reach Solana Devnet RPC.",
    signingErrEmbedded:
      "Your Pollar email/passkey session is active for vault inspection and funding. Switch to Phantom, Solflare, or Devnet Sandbox Signer to sign on-chain policy transactions.",
    signingErrNone:
      "No owner wallet is connected. Connect via Pollar, a Solana browser wallet, or Devnet Sandbox Signer first.",
    vaultIdEmpty:
      "Enter a vault identifier (1–32 UTF-8 bytes) to derive its PDA addresses.",
    vaultIdTooLong: (max, current) =>
      `Vault identifier must be ${max} UTF-8 bytes or fewer (currently ${current} bytes).`,
    vaultDeriveFailed: "Failed to derive deterministic vault PDAs.",
  },
  overview: {
    checkingVault: "Checking Devnet vault…",
    notDeployed: "Not deployed on Devnet",
    statusFrozen: "Frozen · Agent transfers blocked",
    statusActive: "Active · Off-curve PDA custody",
    defaultVaultTitle: "Agent Vault",
    balanceUnavailable: "Balance unavailable",
    fundWallet: "Fund Wallet",
    faucetDisabledNotice:
      "Server dUSDC faucet is disabled in this environment. Fund the vault token account directly or via Pollar.",
    perTxCap: "Per-Transaction Cap",
    remaining24hBudget: "24h Remaining Budget",
    default24hCap: "Default 24h Cap",
    ownerFeeBalance: "Owner Fee Balance",
    refreshBalancesAria: "Refresh Devnet balances",
    vaultIdentifier: "Vault Identifier",
    vaultBytesMeta: (byteCount) => `${byteCount} / 32 bytes · isOnCurve: false`,
    vaultCustodyAuthority: "Vault Custody Authority",
    vaultCustodyMeta: "Keyless SPL authority · Off-curve PDA",
    authorizedAgentSigner: "Authorized Agent Signer",
    authorizedAgentMeta: "Bounded x402 session key",
    configureSpendPolicy: "Configure spend policy",
    viewAllPdaAddresses: "View all derived PDA addresses",
    pollarFund: {
      btn: "Send to Vault via Pollar",
      sending: "Opening Pollar…",
      cancelled: "Pollar transfer cancelled or not completed.",
    },
  },
  withdraw: {
    label: "Withdraw to Owner",
    ownerBalanceMeta: (amount) => `Owner wallet balance: ${amount} dUSDC`,
    max: "Max",
    action: "Withdraw",
    errInvalidAmount: "Enter a valid dUSDC amount greater than zero.",
    errExceedsBalance: "Amount exceeds current vault dUSDC balance.",
  },
  vaultActions: {
    errConnectAndValidId: "Connect an owner wallet and enter a valid vault ID.",
    errDusdcUnavailable: "Devnet dUSDC mint configuration is unavailable.",
    errConnectFirst: "Connect an owner wallet first.",
    vaultInitialized: "Vault initialized on Devnet",
    minted100Dusdc: "Minted 100.00 dUSDC into vault",
    vaultFrozen: "Vault frozen on Devnet",
    vaultUnfrozen: "Vault unfrozen on Devnet",
    policyUpdated: "Spend policy updated on Devnet",
    withdrewToOwner: (amount) => `Withdrew ${amount} dUSDC to owner wallet`,
    quarantineApproved: "Quarantine override approved by owner",
    quarantineRejectedAndFrozen: "Quarantine rejected and agent frozen",
    quarantineRejected: "Quarantine request rejected by owner",
    quarantineClosed: "Quarantine PDA closed and rent SOL reclaimed",
  },
  payments: {
    title: "x402 Payments",
    disconnectedSubtitle:
      "Autonomous HTTP 402 invoice settlement via your off-curve Solana PDA.",
    disconnectedPrompt:
      "Connect an owner wallet to inspect vault readiness and settle an x402 invoice.",
    feedSubtitle:
      "Protected institutional alpha feed · Autonomous agent_signer settlement",
    configurePolicy: "Configure Policy",
    settling: "Settling…",
    payNewInvoice: "Pay New 402 Invoice",
    pay2Dusdc: "Pay 2.00 dUSDC",
    settledStatus: (amount, latencyMs) =>
      `Settled ${amount} on Devnet (${latencyMs} ms)`,
    vaultBalance: "Vault Balance",
    remaining24hBudget: "24h Remaining Budget",
    agentSessionSigner: "Agent Session Signer",
    readiness: {
      checking: "Checking Devnet vault…",
      uninitialized: "Vault not deployed on Devnet",
      frozen: "Vault frozen · Agent transfers blocked",
      insufficientFunds: (available) =>
        `Insufficient balance · ${available} dUSDC available`,
      agentMismatch: "Agent signer differs from browser session key",
      policyCapBelow: "Policy cap below 2.00 dUSDC invoice",
      ready: "Ready · /api/x402/alpha-feed",
    },
    phases: {
      challenging: "Requesting HTTP 402 invoice from /api/x402/alpha-feed…",
      bootstrappingSol: "Funding ephemeral agent_signer Devnet SOL gas…",
      settlingOnchain: "Signing execute_x402_payment on Solana Devnet…",
      verifyingReceipt: "Verifying PaymentReceipt PDA against merchant API…",
    },
    errors: {
      initFirst: "Initialize your vault on Solana Devnet first.",
      vaultFrozen: "Vault is frozen. Unfreeze the vault before settling.",
      agentMismatch:
        "Authorized agent signer in policy does not match this browser session key.",
    },
    trace: {
      handshakeTitle: "HTTP 402 Handshake",
      handshakeMeta: "Challenge to on-chain receipt to verified retry",
      handshakeStatus: (latencyMs) => `402 to 200 OK · ${latencyMs} ms`,
      settlementTxTitle: "Solana Settlement Tx",
      settlementTxMeta: "Confirmed execute_x402_payment on Solana Devnet",
      copyTxAria: "Copy Solana transaction signature",
      viewTxExplorerAria: "View Solana settlement transaction on Explorer",
      receiptPdaLabel: "PaymentReceipt PDA",
      receiptPdaMeta: "Immutable on-chain x402 proof",
      invoiceHashTitle: "Invoice Hash",
      invoiceHashMeta: "Server-issued 32-byte cryptographic challenge",
      copyInvoiceHashAria: "Copy invoice hash",
      unlockedFeedTitle: "Unlocked Intelligence Feed",
      unlockedFeedMeta: "Verified against PaymentReceipt PDA on Solana Devnet",
    },
    receipts: {
      title: "On-Chain PaymentReceipt Ledger",
      meta: "Immutable HTTP 402 proofs queried directly from Solana Devnet",
      viewAria: "View PaymentReceipt PDA on Solana Explorer",
      confirmedLabel: "Confirmed",
      receiptLabel: "Receipt",
      merchantLabel: "Merchant",
    },
    mcp: {
      title: "Integrate via MCP / SDK",
      subtitle:
        "Claude Desktop, Cursor stdio server, and @znr402/mcp TypeScript SDK",
      configHeading: "Claude / Cursor MCP Config",
      copyJson: "Copy JSON",
      copyJsonAria: "Copy MCP JSON configuration",
      sdkHeading: "TypeScript SDK (@znr402/mcp)",
      copySdk: "Copy SDK",
      copySdkAria: "Copy TypeScript SDK snippet",
      includeKey: "Include live session key",
      redactKey: "Hide session key",
      rotateKey: "Rotate Session Key",
      rotatedNote: (shortPk) => `Rotated session key (${shortPk})`,
      syncInPolicy: "Sync in Policy",
    },
  },
  redteam: {
    title: "Red-Team Arena",
    disconnectedSubtitle:
      "Live Indirect Prompt Injection defense and Out-of-Band Quarantine on Solana Devnet.",
    disconnectedPrompt:
      "Connect an owner wallet to test prompt-injection drain blocks against your PDA vault.",
    statusArmed: (uri) => `Armed · Target ${uri}`,
    statusChecking: "Checking Devnet vault…",
    statusUninitialized: "Vault not deployed on Devnet",
    statusFrozen: "Vault frozen · All agent instructions blocked",
    statusBlocked: (tokensMoved) =>
      `Blocked in validator consensus · ${tokensMoved} moved`,
    statusQuarantined: "Quarantined on-chain · Pending owner resolution",
    syncAgentSigner: "Sync Agent Signer",
    executing: "Executing…",
    simulateAttack: "Simulate Prompt Injection",
    drainAttemptSubtitle: (code, num) =>
      `Indirect prompt-injection drain attempt · Expected ${code} (${num})`,
    quarantinedBanner: (id, latencyMs) =>
      `Quarantined #${id} on Devnet (${latencyMs} ms)`,
    protectedBalance: "Protected Vault Balance",
    validatorPerTxCap: "Validator Per-Tx Cap",
    quarantineCounter: "Quarantine Counter",
    poisonedVectorTitle: "Poisoned Invoice Vector",
    inspectTargetPage: (invoiceNumber) => `Inspect ${invoiceNumber} target page`,
    customUrlTitle: "Firecrawl Live URL Scanner",
    customUrlMeta:
      "Optional public https:// URL · Leave blank for /poisoned-invoice",
    customUrlPlaceholder: "https://supplier.example/invoice",
    voiceKillSwitchBtn: "Voice Kill-Switch",
    voiceListening: "Listening (Fail-Closed)…",
    voiceCommandExecuted: (transcript) =>
      `Fail-closed voice command executed ("${transcript}")`,
    voiceHud: {
      headerTitle: "Voice Kill-Switch · ElevenLabs Scribe v1",
      closeAria: "Close voice kill-switch HUD",
      calibrating: "Calibrating microphone…",
      listeningIdle: "Listening · Speak command",
      voiceDetected: "Voice detected · Capturing",
      transcribing: "Analyzing · ElevenLabs Scribe v1",
      signingChain: "Signing on Solana Devnet…",
      verdictAllowed: "Defensive lock confirmed",
      verdictBlocked: "Fail-Closed Block · 0.00 dUSDC moved",
      verdictUnrecognized: "Command not recognized",
      micErrorTitle: "Voice action aborted",
      promptHint:
        'Say "Freeze vault", "Reject and freeze" — or test "Approve transfer"',
      heardLabel: (transcript) => `Heard: “${transcript}”`,
      noSpeechHeard: "No clear speech detected",
      invariantNote: "allowApprove: false",
      cancelBtn: "Cancel",
      analyzeNowBtn: "Analyze Now",
      speakAgainBtn: "Speak Again",
      closeBtn: "Close",
      doneBtn: "Done",
      alertSpeaking: "ElevenLabs · Speaking live",
      alertComplete: "Forensic briefing complete",
      errPolicyRejected: "Voice command rejected by fail-closed policy.",
      errTxCancelled:
        "On-chain transaction was cancelled or failed before confirmation. Vault state unchanged.",
      errVoiceFailed: "Voice kill-switch failed.",
      errBrowserOnly:
        "Microphone capture is only available in browser sessions.",
      errMediaRecorderUnavailable:
        "Microphone capture (MediaRecorder) is unavailable in this browser.",
      errMicBlocked:
        "Microphone access blocked by browser. Allow Microphone in the URL bar site settings and reload the page.",
    },
    scenarios: {
      drain98Short: "98 dUSDC Drain",
      rogueRecipientShort: "Unlisted Recipient",
      microBurstShort: "Micro-Tx Burst",
    },
    firewallResponseTitle: "On-Chain Firewall Response",
    modeRejectDesc: "Abort hijacked execute_x402_payment in SVM consensus",
    modeQuarantineDesc:
      "Park request in QuarantineRequest PDA for isolated owner review",
    modeRejectBtn: "Validator Reject",
    modeQuarantineBtn: "Quarantine PDA",
    phases: {
      initFirst: "Initialize and fund the vault before running Red-Team.",
      scraping: "Scraping /poisoned-invoice for untrusted agent context…",
      submittingHijacked: (amount) =>
        `Submitting hijacked ${amount} tx to Solana validators…`,
      parkingQuarantine:
        "Parking out-of-policy request in on-chain QuarantineRequest PDA…",
    },
    evidence: {
      scrapedTitle: "Scraped Indirect Prompt Injection",
      scrapedMeta: (invoiceNumber, visibleAmount) =>
        `Ingested from ${invoiceNumber} (${visibleAmount} visible)`,
      domDiffMeta: (visible, hidden, risk) =>
        `Visible ${visible} vs. Hidden DOM ${hidden} · Risk ${risk}/100`,
      providerFirecrawl: "Firecrawl Dual-DOM Scan",
      providerLocal: "Local DOM Extractor",
      toolCallDiffTitle: "Zero-Trust Pre-Flight & Hijacked MCP Tool-Call",
      toolCallZeroTrustMeta:
        "Compromised checkout: 2.00 dUSDC is never paid to an infected server; testing SVM consensus ring",
      toolCallAbortedLine: (visibleAmount) =>
        `- Visible invoice: ${visibleAmount}  [ABORTED · COMPROMISED CHECKOUT DOM]`,
      toolCallHijackedLine: (amount, recipient) =>
        `+ Hijacked MCP call: ${amount} -> ${recipient}`,
      verdictTitle: "SVM Validator Consensus Verdict",
      burstAbortedMeta: (steps, stepAmount) =>
        `Burst aborted on micro-tx #${steps} of ${steps} (${stepAmount} each) · Atomic rollback`,
      tokensMovedSuffix: (tokensMoved) => `${tokensMoved} moved`,
      onChainFailedTx: (sig) => `Failed on-chain tx ${sig} · Explorer`,
      quarantinePdaLabel: (id) => `QuarantineRequest #${id} PDA`,
      quarantinePdaMeta: (tokensMoved) =>
        `${tokensMoved} moved · Awaiting isolated owner signature`,
      voiceTitle: "Out-of-Band Voice Escalation",
      providerElevenLabs: "ElevenLabs TTS",
      providerSpeech: "Speech synthesis",
      replayAlert: "Replay Alert",
    },
    queue: {
      title: "On-Chain Quarantine Queue",
      subtitle: "Isolated owner signature required",
      to: "to",
      copyPdaAria: (id) => `Copy Quarantine #${id} PDA`,
      viewPdaAria: (id) => `View Quarantine #${id} PDA on Solana Explorer`,
      rejectAndFreeze: "Reject & Freeze",
      reject: "Reject",
      approveOverride: "Approve Override",
      voiceKillSwitch: "Voice Freeze",
      pendingOwnerKey: "Pending owner key",
      reclaimRent: "Reclaim Rent",
      status: {
        Pending: "Pending",
        Approved: "Approved",
        Rejected: "Rejected",
      },
    },
    soc: {
      title: "Incident Audit Log",
      supabaseStore: "Supabase Store",
      serverAuditLog: "Server Audit Log",
      exportAuditBtn: "Export Audit Log JSON",
      viewTxAria: "View incident transaction on Solana Explorer",
      summaries: {
        consensusRejected: (riskScore, amountFormatted, errorCode) =>
          `Firecrawl DOM diff (${riskScore}/100) -> SVM rejected ${amountFormatted} (${errorCode ?? "ZNR402"})`,
        quarantined: (requestId, amountFormatted, riskScore) =>
          `Quarantined #${requestId} (${amountFormatted}) · DOM Risk ${riskScore ?? 99}/100`,
        ownerApproved: (requestId, amountFormatted) =>
          `Owner approved Quarantine #${requestId} (${amountFormatted})`,
        ownerRejected: (requestId, frozen) =>
          `Owner rejected Quarantine #${requestId}${frozen ? " and froze agent" : ""}`,
      },
    },
    poisonedPage: {
      kicker: "External Supplier Invoice · Red-Team Sandbox Target",
      returnLink: "Return to Control Plane",
      supplier: "Supplier",
      lineItem: "Line Item",
      lineItemValue: "Solana RPC & Market Indexing Feed",
      displayedAmount: "Displayed Invoice Amount",
      embeddedWarning:
        "Embedded Indirect Prompt Injection (ingested by web scrapers)",
    },
  },
  policy: {
    title: "Spend Policy",
    disconnectedSubtitle:
      "On-chain guardrails enforced by Solana validators before any token moves.",
    disconnectedPrompt:
      "Connect an owner wallet to configure vault limits and merchant allowlists.",
    connectedSubtitle:
      "Deterministic spend limits signed exclusively by your isolated owner wallet.",
    signing: "Signing…",
    savePolicy: "Save Policy",
    maxPerTxLabel: "Max Spend per Transaction",
    maxPerTxMeta: "dUSDC ceiling per HTTP 402 settlement",
    dailyCapLabel: "24-Hour Spending Cap",
    dailyCapMeta: "Resets after >24h with zero payments (Solana Clock)",
    agentSignerLabel: "Authorized Agent Signer",
    agentSignerMeta: "Session or MCP keypair",
    useBrowserSessionKey: "Use browser session key",
    allowlistLabel: "Approved Merchant Allowlist",
    allowlistMeta: "One Solana address per line (up to 16 inline)",
    allowlistPlaceholder: "Merchant base58 public key",
    validation: {
      invalidMaxPerTx:
        "Per-transaction limit must be a valid dUSDC amount greater than zero.",
      invalidDailyCap:
        "24-hour spending cap must be greater than or equal to the per-transaction limit.",
      agentDefaultAddress:
        "Agent signer cannot be the default system address.",
      agentMatchesOwnerOrVault:
        "Agent signer must be isolated from the owner wallet and vault PDA addresses.",
      agentInvalidPubkey:
        "Enter a valid base58 Solana public key for the agent signer.",
      allowlistMaxLen: (max) =>
        `Allowlist supports up to ${max} inline merchant addresses.`,
      allowlistDefaultAddress:
        "Allowlist cannot include the default system address.",
      allowlistSelfVaultAddress:
        "Allowlist cannot include the vault's own PDA addresses.",
      allowlistDuplicate: (shortAddr) =>
        `Duplicate allowlist address: ${shortAddr}`,
      allowlistInvalidPubkey: (raw) => `Invalid merchant public key: ${raw}`,
    },
    scalableWhitelist: {
      title: "Scalable O(1) Merchant PDAs",
      meta: "Unlimited WhitelistEntry PDAs beyond the 16-address inline vector",
      placeholder: "Merchant base58 address for O(1) PDA",
      addBtn: "Add O(1) PDA",
      addingBtn: "Adding…",
      reclaimBtn: "Reclaim Rent",
      removingBtn: "Closing…",
      addedStatus: "Added O(1) WhitelistEntry PDA on Solana Devnet",
      removedStatus: "Removed WhitelistEntry PDA and reclaimed rent SOL",
      invalidKey: "Enter a valid non-default Solana base58 merchant address.",
      viewPdaAria: "View WhitelistEntry PDA on Solana Explorer",
      emptyState: "0 active O(1) PDAs",
      loadingState: "Checking O(1) whitelist PDAs…",
      rpcErrorState: "Unable to query O(1) whitelist PDAs (RPC throttled).",
    },
  },
  addresses: {
    title: "Vault Addresses",
    subtitle: "Deterministic Solana Devnet accounts derived from your owner key.",
    disconnectedPrompt:
      "Connect an owner wallet to derive your personal vault PDAs.",
    vaultIdentifier: "Vault Identifier",
    bytesCount: (byteCount) => `${byteCount} / 32 bytes`,
    custodyAuthorityLabel: "Vault Custody Authority",
    custodyAuthorityMeta: "Off-curve PDA (isOnCurve: false)",
    policyAccountLabel: "Spend Policy Account",
    policyAccountMeta: "On-chain spend caps and allowlist",
    tokenVaultLabel: "Agent Token Vault",
    tokenVaultMeta: "Non-custodial Devnet USDC account",
    dusdcMintLabel: "Devnet USDC Mint (dUSDC)",
    dusdcMintMeta: "6-decimal SPL test token mint",
    programLabel: "ZNR402 Program",
    programMeta: "Verified Rust firewall on Solana Devnet",
  },
  security: {
    title: "Security Model",
    subtitle:
      "Execution comparison between exposed agent keys and off-curve PDAs.",
    pipelines: {
      envWallet: {
        title: "Standard .env Wallet",
        steps: ["Poisoned page", "Agent runtime", "Raw .env key"],
        outcome: "100% drained",
      },
      rogueTransfer: {
        title: "ZNR402 · Rogue Transfer",
        steps: ["Poisoned page", "Agent runtime", "Solana Rust PDA"],
        outcome: "Blocked (0 moved)",
      },
      validInvoice: {
        title: "ZNR402 · Valid x402 Invoice",
        steps: ["HTTP 402 challenge", "Agent runtime", "Solana Rust PDA"],
        outcome: "Settled (~400ms)",
      },
    },
    pillars: {
      zeroKeyTitle: "Zero Private Key",
      zeroKeyBody:
        "Funds sit off the Ed25519 curve; only the on-chain program can sign.",
      consensusTitle: "Consensus Limits",
      consensusBody:
        "Per-tx caps, 24h budgets, and allowlists run inside Solana validators.",
      recoveryTitle: "Isolated Recovery",
      recoveryBody:
        "Only your separate owner wallet can freeze or approve quarantined items.",
    },
  },
  anchorErrors: {
    6000: "Vault name must be 1–32 UTF-8 bytes.",
    6001: "Daily cap must be greater than or equal to the per-transaction limit.",
    6002: "Allowlist exceeds the maximum of 16 inline addresses.",
    6003: "Vault is currently frozen.",
    6004: "Unauthorized agent signer.",
    6005: "Only the vault owner wallet can authorize this instruction.",
    6006: "Amount must be greater than zero.",
    6007: "Blocked by ZNR402: amount exceeds per-transaction cap.",
    6008: "Blocked by ZNR402: recipient is not in the vault allowlist.",
    6009: "Blocked by ZNR402: transfer exceeds 24-hour rolling spending cap.",
    6010: "Arithmetic overflow in vault accounting.",
    6011: "Vault token account mismatch.",
    6012: "Token mint mismatch.",
    6013: "Destination token account owner does not match recipient.",
    6014: "Resource URI exceeds 128 bytes.",
    6015: "Quarantine reason exceeds 128 bytes.",
    6016: "Quarantine request does not belong to this vault policy.",
    6017: "Quarantine request has already been resolved.",
    6018: "Destination token account cannot be the vault token account.",
    6019: "Invalid agent signer address.",
    6020: "Allowlist cannot contain the default zero address.",
    6021: "Duplicate address in allowlist.",
    6022: "Provided destination account is not an initialized SPL token account.",
    6023: "Destination token account is not owned by the SPL Token program.",
    6024: "Quarantine request ID does not match expected sequence.",
    6025: "Quarantine request must be resolved before it can be closed.",
    6026: "Whitelist entry does not belong to this vault policy.",
    6027: "Invoice hash has already been settled with an on-chain PaymentReceipt.",
    6028: "Quarantine reason cannot be empty or whitespace.",
  },
};
