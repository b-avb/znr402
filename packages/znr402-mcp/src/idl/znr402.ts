/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/znr402.json`.
 */
export type Znr402 = {
  "address": "3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB",
  "metadata": {
    "name": "znr402",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "ZNR402: On-chain Rust PDA firewall & x402 CPI adapter for autonomous AI agents on Solana"
  },
  "instructions": [
    {
      "name": "addWhitelistEntry",
      "discriminator": [
        150,
        200,
        2,
        55,
        226,
        43,
        50,
        203
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy"
        },
        {
          "name": "whitelistEntry",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  104,
                  105,
                  116,
                  101,
                  108,
                  105,
                  115,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              },
              {
                "kind": "arg",
                "path": "recipient"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "recipient",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "closePaymentReceipt",
      "discriminator": [
        192,
        42,
        180,
        252,
        51,
        166,
        11,
        158
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy",
          "relations": [
            "paymentReceipt"
          ]
        },
        {
          "name": "paymentReceipt",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeQuarantine",
      "discriminator": [
        102,
        168,
        125,
        111,
        114,
        64,
        118,
        95
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy",
          "relations": [
            "quarantineRequest"
          ]
        },
        {
          "name": "quarantineRequest",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "createQuarantineRequest",
      "discriminator": [
        63,
        196,
        165,
        249,
        236,
        87,
        212,
        216
      ],
      "accounts": [
        {
          "name": "agentSigner",
          "writable": true,
          "signer": true
        },
        {
          "name": "vaultPolicy",
          "writable": true
        },
        {
          "name": "proposedRecipient"
        },
        {
          "name": "quarantineRequest",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  113,
                  117,
                  97,
                  114,
                  97,
                  110,
                  116,
                  105,
                  110,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              },
              {
                "kind": "arg",
                "path": "requestId"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "requestId",
          "type": "u64"
        },
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "invoiceHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "reason",
          "type": "string"
        }
      ]
    },
    {
      "name": "executeX402Payment",
      "discriminator": [
        121,
        36,
        238,
        3,
        84,
        29,
        176,
        37
      ],
      "accounts": [
        {
          "name": "agentSigner",
          "writable": true,
          "signer": true
        },
        {
          "name": "vaultPolicy",
          "writable": true
        },
        {
          "name": "vaultAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              }
            ]
          }
        },
        {
          "name": "vaultTokenAccount",
          "writable": true
        },
        {
          "name": "recipient",
          "docs": [
            "and against `destination_token_account.owner`."
          ]
        },
        {
          "name": "destinationTokenAccount",
          "writable": true
        },
        {
          "name": "paymentReceipt",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  120,
                  52,
                  48,
                  50,
                  95,
                  114,
                  101,
                  99,
                  101,
                  105,
                  112,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              },
              {
                "kind": "arg",
                "path": "invoiceHash"
              }
            ]
          }
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "whitelistEntry",
          "docs": [
            "Validated in handler for program ownership, discriminator, `vault_policy` match, and canonical PDA seeds."
          ],
          "optional": true
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "invoiceHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "resourceUri",
          "type": "string"
        }
      ]
    },
    {
      "name": "initializeVault",
      "discriminator": [
        48,
        191,
        163,
        44,
        71,
        129,
        63,
        164
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "tokenMint"
        },
        {
          "name": "vaultPolicy",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116,
                  95,
                  112,
                  111,
                  108,
                  105,
                  99,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "arg",
                "path": "vaultName"
              }
            ]
          }
        },
        {
          "name": "vaultAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              }
            ]
          }
        },
        {
          "name": "vaultTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116,
                  95,
                  116,
                  111,
                  107,
                  101,
                  110,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              }
            ]
          }
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "rent",
          "address": "SysvarRent111111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "vaultName",
          "type": "string"
        },
        {
          "name": "agentSigner",
          "type": "pubkey"
        },
        {
          "name": "maxPerTx",
          "type": "u64"
        },
        {
          "name": "dailyCap",
          "type": "u64"
        },
        {
          "name": "initialWhitelist",
          "type": {
            "vec": "pubkey"
          }
        }
      ]
    },
    {
      "name": "removeWhitelistEntry",
      "discriminator": [
        134,
        164,
        192,
        96,
        65,
        236,
        254,
        209
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy",
          "writable": true
        },
        {
          "name": "whitelistEntry",
          "docs": [
            "canonical PDA verification, and `vault_policy` match before closing to `owner`."
          ],
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "resetDailyWindow",
      "discriminator": [
        72,
        25,
        60,
        144,
        31,
        67,
        66,
        106
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "resolveQuarantine",
      "discriminator": [
        40,
        110,
        23,
        209,
        222,
        72,
        125,
        26
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy",
          "writable": true,
          "relations": [
            "quarantineRequest"
          ]
        },
        {
          "name": "vaultAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              }
            ]
          }
        },
        {
          "name": "vaultTokenAccount",
          "writable": true
        },
        {
          "name": "quarantineRequest",
          "writable": true
        },
        {
          "name": "destinationTokenAccount",
          "docs": [
            "allowing `resolve_quarantine(false, ...)` to succeed even if `proposed_recipient` has no ATA."
          ],
          "writable": true
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "paymentReceipt",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  120,
                  52,
                  48,
                  50,
                  95,
                  114,
                  101,
                  99,
                  101,
                  105,
                  112,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              },
              {
                "kind": "account",
                "path": "quarantine_request.invoice_hash",
                "account": "quarantineRequest"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "approve",
          "type": "bool"
        },
        {
          "name": "freezeAgentOnReject",
          "type": "bool"
        }
      ]
    },
    {
      "name": "setFreeze",
      "discriminator": [
        202,
        80,
        109,
        208,
        130,
        144,
        26,
        233
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "isFrozen",
          "type": "bool"
        }
      ]
    },
    {
      "name": "updatePolicy",
      "discriminator": [
        212,
        245,
        246,
        7,
        163,
        151,
        18,
        57
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "newAgentSigner",
          "type": "pubkey"
        },
        {
          "name": "newMaxPerTx",
          "type": "u64"
        },
        {
          "name": "newDailyCap",
          "type": "u64"
        },
        {
          "name": "newWhitelist",
          "type": {
            "vec": "pubkey"
          }
        }
      ]
    },
    {
      "name": "upsertWhitelistCap",
      "discriminator": [
        87,
        176,
        112,
        212,
        38,
        58,
        222,
        56
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy",
          "writable": true
        },
        {
          "name": "whitelistEntry",
          "docs": [
            "or updated in-place if 89B v2."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  104,
                  105,
                  116,
                  101,
                  108,
                  105,
                  115,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              },
              {
                "kind": "arg",
                "path": "recipient"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "recipient",
          "type": "pubkey"
        },
        {
          "name": "maxPerTx",
          "type": "u64"
        }
      ]
    },
    {
      "name": "withdrawOwner",
      "discriminator": [
        229,
        130,
        29,
        107,
        229,
        152,
        167,
        190
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "vaultPolicy"
          ]
        },
        {
          "name": "vaultPolicy"
        },
        {
          "name": "vaultAuthority",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "vaultPolicy"
              }
            ]
          }
        },
        {
          "name": "vaultTokenAccount",
          "writable": true
        },
        {
          "name": "ownerTokenAccount",
          "writable": true
        },
        {
          "name": "tokenProgram"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "paymentReceipt",
      "discriminator": [
        168,
        198,
        209,
        4,
        60,
        235,
        126,
        109
      ]
    },
    {
      "name": "quarantineRequest",
      "discriminator": [
        94,
        232,
        49,
        38,
        159,
        63,
        243,
        125
      ]
    },
    {
      "name": "vaultPolicy",
      "discriminator": [
        114,
        95,
        33,
        99,
        228,
        82,
        116,
        98
      ]
    },
    {
      "name": "whitelistEntry",
      "discriminator": [
        51,
        70,
        173,
        81,
        219,
        192,
        234,
        62
      ]
    }
  ],
  "events": [
    {
      "name": "dailyWindowReset",
      "discriminator": [
        104,
        188,
        32,
        215,
        123,
        172,
        156,
        229
      ]
    },
    {
      "name": "ownerWithdrawn",
      "discriminator": [
        61,
        163,
        82,
        71,
        25,
        148,
        131,
        143
      ]
    },
    {
      "name": "paymentReceiptClosed",
      "discriminator": [
        173,
        157,
        135,
        124,
        130,
        118,
        36,
        27
      ]
    },
    {
      "name": "policyUpdated",
      "discriminator": [
        225,
        112,
        112,
        67,
        95,
        236,
        245,
        161
      ]
    },
    {
      "name": "quarantineClosed",
      "discriminator": [
        190,
        95,
        78,
        38,
        164,
        149,
        110,
        190
      ]
    },
    {
      "name": "quarantineResolved",
      "discriminator": [
        89,
        204,
        68,
        113,
        117,
        166,
        170,
        16
      ]
    },
    {
      "name": "transferQuarantined",
      "discriminator": [
        192,
        54,
        99,
        71,
        141,
        202,
        155,
        158
      ]
    },
    {
      "name": "vaultFreezeToggled",
      "discriminator": [
        231,
        7,
        35,
        201,
        132,
        216,
        86,
        249
      ]
    },
    {
      "name": "vaultInitialized",
      "discriminator": [
        180,
        43,
        207,
        2,
        18,
        71,
        3,
        75
      ]
    },
    {
      "name": "whitelistCapUpdated",
      "discriminator": [
        11,
        92,
        233,
        42,
        139,
        51,
        90,
        74
      ]
    },
    {
      "name": "whitelistEntryAdded",
      "discriminator": [
        211,
        222,
        181,
        247,
        213,
        104,
        195,
        55
      ]
    },
    {
      "name": "whitelistEntryRemoved",
      "discriminator": [
        201,
        49,
        12,
        250,
        229,
        150,
        219,
        181
      ]
    },
    {
      "name": "x402PaymentSettled",
      "discriminator": [
        39,
        52,
        250,
        132,
        111,
        45,
        151,
        172
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "invalidVaultName",
      "msg": "Vault name must be between 1 and 32 bytes."
    },
    {
      "code": 6001,
      "name": "invalidLimitConfiguration",
      "msg": "Spending limits must be positive and daily_cap >= max_per_tx."
    },
    {
      "code": 6002,
      "name": "whitelistTooLarge",
      "msg": "Recipient allowlist exceeds maximum capacity (16)."
    },
    {
      "code": 6003,
      "name": "vaultFrozen",
      "msg": "Vault is currently frozen by owner emergency kill-switch."
    },
    {
      "code": 6004,
      "name": "unauthorizedAgent",
      "msg": "Signer does not match the authorized agent session key."
    },
    {
      "code": 6005,
      "name": "unauthorizedOwner",
      "msg": "Signer does not match the isolated human vault owner."
    },
    {
      "code": 6006,
      "name": "invalidAmount",
      "msg": "Transfer amount must be greater than zero."
    },
    {
      "code": 6007,
      "name": "exceedsMaxPerTx",
      "msg": "Blocked by ZNR402: amount exceeds per-transaction cap."
    },
    {
      "code": 6008,
      "name": "recipientNotWhitelisted",
      "msg": "Blocked by ZNR402: recipient is not in the vault allowlist."
    },
    {
      "code": 6009,
      "name": "exceedsDailyCap",
      "msg": "Blocked by ZNR402: transfer exceeds 24-hour rolling spending cap."
    },
    {
      "code": 6010,
      "name": "mathOverflow",
      "msg": "Arithmetic overflow in vault accounting."
    },
    {
      "code": 6011,
      "name": "invalidVaultTokenAccount",
      "msg": "Provided token account does not match the vault's PDA token account."
    },
    {
      "code": 6012,
      "name": "mintMismatch",
      "msg": "Token mint does not match vault policy mint."
    },
    {
      "code": 6013,
      "name": "destinationOwnerMismatch",
      "msg": "Destination token account owner does not match recipient."
    },
    {
      "code": 6014,
      "name": "uriTooLong",
      "msg": "Resource URI exceeds 128 bytes."
    },
    {
      "code": 6015,
      "name": "reasonTooLong",
      "msg": "Quarantine reason exceeds 128 bytes."
    },
    {
      "code": 6016,
      "name": "quarantineVaultMismatch",
      "msg": "Quarantine request does not belong to this vault policy."
    },
    {
      "code": 6017,
      "name": "quarantineAlreadyResolved",
      "msg": "Quarantine request has already been resolved."
    },
    {
      "code": 6018,
      "name": "selfTransferNotAllowed",
      "msg": "Destination token account cannot be the vault token account."
    },
    {
      "code": 6019,
      "name": "invalidAgentSigner",
      "msg": "Agent signer cannot be the default pubkey."
    },
    {
      "code": 6020,
      "name": "invalidWhitelistEntry",
      "msg": "Whitelist entry cannot be the default pubkey."
    },
    {
      "code": 6021,
      "name": "duplicateWhitelistEntry",
      "msg": "Whitelist cannot contain duplicate addresses."
    },
    {
      "code": 6022,
      "name": "invalidTokenAccount",
      "msg": "Provided destination account is not an initialized SPL token account."
    },
    {
      "code": 6023,
      "name": "invalidTokenAccountOwner",
      "msg": "Destination token account is not owned by the SPL Token program."
    },
    {
      "code": 6024,
      "name": "invalidQuarantineRequestId",
      "msg": "Quarantine request_id must equal vault_policy.quarantine_count + 1."
    },
    {
      "code": 6025,
      "name": "quarantineNotResolved",
      "msg": "Quarantine request must be resolved before it can be closed."
    },
    {
      "code": 6026,
      "name": "whitelistVaultMismatch",
      "msg": "Whitelist entry does not belong to this vault policy."
    },
    {
      "code": 6027,
      "name": "invoiceAlreadySettled",
      "msg": "Invoice hash has already been settled with an on-chain PaymentReceipt."
    },
    {
      "code": 6028,
      "name": "invalidQuarantineReason",
      "msg": "Quarantine reason cannot be empty or whitespace-only."
    },
    {
      "code": 6029,
      "name": "exceedsMerchantCap",
      "msg": "Blocked by ZNR402: amount exceeds per-merchant spending cap."
    },
    {
      "code": 6030,
      "name": "receiptVaultMismatch",
      "msg": "Payment receipt does not belong to this vault policy."
    },
    {
      "code": 6031,
      "name": "invalidWhitelistAccount",
      "msg": "Provided whitelist entry account is invalid or corrupted."
    },
    {
      "code": 6032,
      "name": "missingTokenMint",
      "msg": "Token-2022 transfers require the vault token_mint account in remaining_accounts."
    }
  ],
  "types": [
    {
      "name": "dailyWindowReset",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "previousSpent",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "ownerWithdrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "ownerTokenAccount",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "paymentReceipt",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "agentSigner",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "tokenMint",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "invoiceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "resourceUri",
            "type": "string"
          },
          {
            "name": "paidAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "paymentReceiptClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "receipt",
            "type": "pubkey"
          },
          {
            "name": "invoiceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "lamportsReclaimed",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "policyUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "agentSigner",
            "type": "pubkey"
          },
          {
            "name": "maxPerTx",
            "type": "u64"
          },
          {
            "name": "dailyCap",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "quarantineClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "quarantineRequest",
            "type": "pubkey"
          },
          {
            "name": "requestId",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "quarantineRequest",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "requestId",
            "type": "u64"
          },
          {
            "name": "proposedRecipient",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "invoiceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "reason",
            "type": "string"
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "quarantineStatus"
              }
            }
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "resolvedAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "quarantineResolved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "quarantineRequest",
            "type": "pubkey"
          },
          {
            "name": "approved",
            "type": "bool"
          },
          {
            "name": "vaultFrozen",
            "type": "bool"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "quarantineStatus",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "pending"
          },
          {
            "name": "approved"
          },
          {
            "name": "rejected"
          }
        ]
      }
    },
    {
      "name": "transferQuarantined",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "quarantineRequest",
            "type": "pubkey"
          },
          {
            "name": "requestId",
            "type": "u64"
          },
          {
            "name": "proposedRecipient",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "reason",
            "type": "string"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "vaultFreezeToggled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "isFrozen",
            "type": "bool"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "vaultInitialized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "agentSigner",
            "type": "pubkey"
          },
          {
            "name": "tokenMint",
            "type": "pubkey"
          },
          {
            "name": "maxPerTx",
            "type": "u64"
          },
          {
            "name": "dailyCap",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "vaultPolicy",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "agentSigner",
            "type": "pubkey"
          },
          {
            "name": "tokenMint",
            "type": "pubkey"
          },
          {
            "name": "vaultTokenAccount",
            "type": "pubkey"
          },
          {
            "name": "vaultName",
            "type": "string"
          },
          {
            "name": "maxPerTx",
            "type": "u64"
          },
          {
            "name": "dailyCap",
            "type": "u64"
          },
          {
            "name": "spentInWindow",
            "type": "u64"
          },
          {
            "name": "windowStartTs",
            "type": "i64"
          },
          {
            "name": "isFrozen",
            "type": "bool"
          },
          {
            "name": "whitelist",
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "totalSettled",
            "type": "u64"
          },
          {
            "name": "quarantineCount",
            "type": "u64"
          },
          {
            "name": "policyBump",
            "type": "u8"
          },
          {
            "name": "authorityBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "whitelistCapUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "whitelistEntry",
            "type": "pubkey"
          },
          {
            "name": "maxPerTx",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "whitelistEntry",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "addedAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "maxPerTx",
            "docs": [
              "Optional per-merchant spending ceiling in base token units.",
              "`0` inherits `vault_policy.max_per_tx`; `> 0` enforces `amount <= max_per_tx` per merchant."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "whitelistEntryAdded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "whitelistEntry",
            "type": "pubkey"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "whitelistEntryRemoved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "whitelistEntry",
            "type": "pubkey"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "x402PaymentSettled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vaultPolicy",
            "type": "pubkey"
          },
          {
            "name": "receipt",
            "type": "pubkey"
          },
          {
            "name": "agentSigner",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "invoiceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "resourceUri",
            "type": "string"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    }
  ]
};

export type Aegis402 = Znr402;
