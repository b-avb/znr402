import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { AppProviders } from "@/providers/AppProviders";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "ZNR402 — On-Chain Surge-Clamping Firewall for Autonomous AI Agents",
  description:
    "Keyless Solana PDA vaults and HTTP 402 payment guardrails that clamp prompt-injection wallet drains in validator consensus.",
};

interface RootLayoutProps {
  readonly children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html
      lang="en"
      className={`dark ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-dvh bg-aegis-canvas font-sans text-aegis-primary antialiased selection:bg-white/15 selection:text-white">
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
