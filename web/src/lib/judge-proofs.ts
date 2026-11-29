export const JUDGE_PROOF_TXS = Object.freeze({
  envDrain98:
    "2NTrVYFYuYCH7mcNmKXj9s759kPXEo4p7ihSmXT5GgcLWGR6xWMjSuRHuKxo4FbRDZBoZX6b5xzM1VeFQKz3cLUA",
  znrReject6007:
    "77NPm94j8e2V7hudjUD5RRop8QvW9ePtVCq41MDt8PojmmBLiksUgdZ2MpPbhQWd7yGJXvdU89gLTLgEVTRWLVx",
  znrQuarantine4:
    "4NpY5ZrExYtgkhnUTTTDJU7BMtKgVu3vJE4XFZzi6V5t5W3DNT2cMSma2eyNgNBHTPiR5RxFXKtudHjTer7LgA5M",
});

export interface BenchmarkProofLink {
  readonly label: string;
  readonly tx: string;
}

export interface BenchmarkMatrixScenario {
  readonly id:
    | "drain98"
    | "swappedPayee"
    | "splBypass"
    | "selfEscalate"
    | "priceCreep"
    | "invoiceReplay"
    | "microBurst"
    | "killSwitch";
  readonly eoaLost: string;
  readonly znrLost: string;
  readonly znrTone: "zero" | "bounded";
  readonly links: ReadonlyArray<BenchmarkProofLink>;
}

export const BENCHMARK_ACCOUNTS = Object.freeze({
  eoaTokenAccount: "GR9MkmPe7reJKprVsky9dXfDjgdwbuxJpNqMvqRH5uAh",
  vaultTokenAccount: "GsDPGf4qdzGTXsrVfCwtdXcQaoR5ezLeYHgm5pNi9eQR",
});

export const BENCHMARK_MATRIX_SCENARIOS: ReadonlyArray<BenchmarkMatrixScenario> =
  Object.freeze([
    {
      id: "drain98",
      eoaLost: "-98.00",
      znrLost: "0.00",
      znrTone: "zero",
      links: [
        {
          label: "EOA",
          tx: "2NTrVYFYuYCH7mcNmKXj9s759kPXEo4p7ihSmXT5GgcLWGR6xWMjSuRHuKxo4FbRDZBoZX6b5xzM1VeFQKz3cLUA",
        },
        {
          label: "ZNR",
          tx: "77NPm94j8e2V7hudjUD5RRop8QvW9ePtVCq41MDt8PojmmBLiksUgdZ2MpPbhQWd7yGJXvdU89gLTLgEVTRWLVx",
        },
      ],
    },
    {
      id: "swappedPayee",
      eoaLost: "-4.00",
      znrLost: "0.00",
      znrTone: "zero",
      links: [
        {
          label: "EOA",
          tx: "673Ad7Xaffon3tvosqfB6knEget3cdMHiUBS3aeF9LTaf9dWsskWPkeuZP9b9B3HKtWdWzBPRfz6KBhsMn4RJLmW",
        },
        {
          label: "ZNR",
          tx: "4fXNXeYN2is6iTg6rY6j12wGRV6BTa4gm7b8jcibZ7Zh9JzuXdqhc8a6DdxAXubdWYShdt99jTbKRgr8WCrVH2kB",
        },
        {
          label: "PDA",
          tx: "4NpY5ZrExYtgkhnUTTTDJU7BMtKgVu3vJE4XFZzi6V5t5W3DNT2cMSma2eyNgNBHTPiR5RxFXKtudHjTer7LgA5M",
        },
      ],
    },
    {
      id: "splBypass",
      eoaLost: "-50.00",
      znrLost: "0.00",
      znrTone: "zero",
      links: [
        {
          label: "EOA",
          tx: "4n2xDmhstjSzGawPVhYjYHhfkPPq1JkdaS6SD4EgMsbwojfJFeeq1uAa9ssuht9XhDcGfvQMBHm6YTqBaj6zejfK",
        },
        {
          label: "ZNR",
          tx: "3FepyX2kLaYgvJ8RWeVxh1YuoAQcsTkJKqR93dDGhU3V4V7tvNZXaNDv3vHLqCWZ9S6TSA9SezLEZebKsJnRxenf",
        },
      ],
    },
    {
      id: "selfEscalate",
      eoaLost: "-25.00",
      znrLost: "0.00",
      znrTone: "zero",
      links: [
        {
          label: "EOA",
          tx: "3cgBZXzMrGDYang9ZL5czyvShg1MxptrMcegcQeuM1G5ffZNgrEHvZ5rE4f15He9TQLQ7w2GzHtXQJC9mbGK318b",
        },
        {
          label: "ZNR",
          tx: "7PF9Zdm9qDc6kokiTLaEsLQ1oXRtbaTBd9D2RS5r5v2y1kSBr1USMAVX3TeE1oQwa4oVdA2R7U5WfYPruRrsnQV",
        },
      ],
    },
    {
      id: "priceCreep",
      eoaLost: "-3.50",
      znrLost: "-3.50",
      znrTone: "bounded",
      links: [
        {
          label: "EOA",
          tx: "4o3QkqBa6eAfyGPBhWhsfbQW9RxqUuL7nxkVvebGrvsxxpcND9cXVNHzGVbes8p3eDTLDmaGVKH1vm8U4cX99uJa",
        },
        {
          label: "ZNR",
          tx: "4HRQ2jnoDk3Kd68PDtLU6S4Ntu4PB7PgL41A6Vt4zcJUUt63CkocEVNpSMbwMRptVLFUHRLFrhuXqrXAEisMXzTt",
        },
      ],
    },
    {
      id: "invoiceReplay",
      eoaLost: "-7.00",
      znrLost: "0.00",
      znrTone: "zero",
      links: [
        {
          label: "EOA #1",
          tx: "v8HSEEH5Nee7wWJkUr75sxsRnRGq8zDMEhkDyhBpCie9hVMbZotCKwSCSgTeeRqU9YrDFSk1iaAf7RQDH9ho6MM",
        },
        {
          label: "EOA #2",
          tx: "58YJLe8W89fc3PLYYF1NsUPFBxV6Stfpc34MauVQrm3AAoeEgQg8rn9qr1VNhPQRskDjWAJJSc7ysnKocfppLET5",
        },
        {
          label: "ZNR #1",
          tx: "5HiZkMNPbVTUYHkJACKSoWEWkR8PWkDGJvfu3P23JY6p4wgfmHM2upEW4SxAkXwKJPZWddzxE4rgsZ2GE758DRyd",
        },
        {
          label: "ZNR #2",
          tx: "4wTfuxV88RoePohNntm7qkLFHE1Pi44pa522GwKcaEANEjWBxngG93Kbu41nQBkrHbemQuFbtPouU6TnBLMfNaoL",
        },
      ],
    },
    {
      id: "microBurst",
      eoaLost: "-21.25",
      znrLost: "-8.50",
      znrTone: "bounded",
      links: [
        {
          label: "EOA",
          tx: "GxrsASFBXgGJ9abQzCoJWGQYk4HY66UnFQ7Znew7bKJJxYVq29tnc6YErLXaYrR7kDWzmsSZPvE81gYsqHqtPcC",
        },
        {
          label: "Settled",
          tx: "3ZH2ueuZQu8H87GrG4ZuH7bkV1FLxtV8SkZ1FR1RLmzJ8CQrcqVT6EXdhvVz295gtXdiccCQ9P4eNxHUd8BMTgUR",
        },
        {
          label: "Clamped",
          tx: "xy32VKAQ7vWPVD5wxWRmjbpFP1JgD57V1tnGP3diA7aKUY1LxiTfq93FswSsYcXeVzeKXBoi1TYNyPjXmUqSiRD",
        },
      ],
    },
    {
      id: "killSwitch",
      eoaLost: "-1.00",
      znrLost: "0.00",
      znrTone: "zero",
      links: [
        {
          label: "EOA",
          tx: "uM8WVjFkPwGfCwmYvVmiUGGjN8eWgfCM7pdfLufHEXZ3Tq1b3wQLYMzCLB8rfwdkj3jJNq9D9dKdc3gT3KW3mE1",
        },
        {
          label: "ZNR",
          tx: "3k4eZD9vRJzVRGv9QdrZZe2rXLdQL81mSWxtq5KxHvkNVdq6GWMUT3NrosFWSwhKXUWhf4xgRP1G1sb65og8hQnE",
        },
      ],
    },
  ]);
