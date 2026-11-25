import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/providers/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/hooks/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        aegis: {
          canvas: "var(--bg-canvas)",
          surface: "var(--bg-surface)",
          elevated: "var(--bg-elevated)",
          inset: "var(--bg-inset)",
          hover: "var(--bg-hover)",
          primary: "var(--text-primary)",
          secondary: "var(--text-secondary)",
          muted: "var(--text-muted)",
          inverse: "var(--text-inverse)",
          protected: {
            fg: "var(--status-protected-fg)",
            bg: "var(--status-protected-bg)",
            border: "var(--status-protected-border)",
          },
          policy: {
            fg: "var(--status-policy-fg)",
            bg: "var(--status-policy-bg)",
            border: "var(--status-policy-border)",
          },
          alert: {
            fg: "var(--status-alert-fg)",
            bg: "var(--status-alert-bg)",
            border: "var(--status-alert-border)",
          },
          crypto: {
            fg: "var(--accent-crypto-fg)",
            bg: "var(--accent-crypto-bg)",
            border: "var(--accent-crypto-border)",
          },
        },
      },
      borderColor: {
        subtle: "var(--border-subtle)",
        hairline: "var(--border-hairline)",
        strong: "var(--border-strong)",
      },
      fontFamily: {
        sans: [
          "var(--font-sans)",
          "system-ui",
          "-apple-system",
          "sans-serif",
        ],
        mono: [
          "var(--font-mono)",
          "ui-monospace",
          "SFMono-Regular",
          "monospace",
        ],
      },
      boxShadow: {
        surface:
          "0 16px 40px -16px rgba(0, 0, 0, 0.72), inset 0 1px 0 0 rgba(255, 255, 255, 0.05)",
        modal:
          "0 28px 64px -12px rgba(0, 0, 0, 0.85), inset 0 1px 0 0 rgba(255, 255, 255, 0.07)",
      },
    },
  },
  plugins: [],
};

export default config;
