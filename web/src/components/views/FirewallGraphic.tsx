"use client";

import { useI18n } from "@/i18n";

export function FirewallGraphic() {
  const { m } = useI18n();

  return (
    <div className="w-full max-w-[440px]" aria-hidden="true">
      <svg
        width="440"
        height="132"
        viewBox="0 0 440 132"
        fill="none"
        className="h-auto w-full select-none"
      >
        {/* Left Track: Agent -> Firewall */}
        <line
          x1="92"
          y1="52"
          x2="170"
          y2="52"
          stroke="rgba(255,255,255,0.16)"
          strokeWidth="1"
        />
        <polygon points="170,52 165,49 165,55" fill="rgba(255,255,255,0.35)" />

        {/* Right Track: Firewall -> Vault */}
        <line
          x1="270"
          y1="52"
          x2="348"
          y2="52"
          stroke="rgba(52,211,153,0.45)"
          strokeWidth="1"
        />
        <polygon points="348,52 343,49 343,55" fill="#34D399" />

        {/* Blocked Vertical Drop from Center Firewall */}
        <line
          x1="220"
          y1="82"
          x2="220"
          y2="108"
          stroke="rgba(248,113,113,0.35)"
          strokeWidth="1"
          strokeDasharray="2 2"
        />

        {/* Node 1: AI Agent */}
        <rect
          x="12"
          y="30"
          width="80"
          height="44"
          rx="8"
          fill="#0E0E11"
          stroke="rgba(255,255,255,0.08)"
        />
        <text
          x="52"
          y="50"
          textAnchor="middle"
          fill="#E4E4E7"
          fontSize="11"
          fontWeight="500"
        >
          {m.graphic.aiAgent}
        </text>
        <text
          x="52"
          y="64"
          textAnchor="middle"
          fill="#71717A"
          fontSize="9.5"
        >
          {m.graphic.x402Client}
        </text>

        {/* Center Focal Node: Aegis402 PDA Firewall */}
        <rect
          x="170"
          y="22"
          width="100"
          height="60"
          rx="10"
          fill="#131317"
          stroke="rgba(255,255,255,0.22)"
        />
        <path
          d="M220 33L214.5 35.4V39.8C214.5 43.2 216.8 46.1 220 47C223.2 46.1 225.5 43.2 225.5 39.8V35.4L220 33Z"
          stroke="#F4F4F5"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <text
          x="220"
          y="61"
          textAnchor="middle"
          fill="#FAFAFA"
          fontSize="11"
          fontWeight="600"
        >
          Aegis402
        </text>
        <text
          x="220"
          y="73"
          textAnchor="middle"
          fill="#A1A1AA"
          fontSize="9.5"
        >
          {m.graphic.rustPdaCheck}
        </text>

        {/* Node 3: Keyless Vault */}
        <rect
          x="348"
          y="30"
          width="80"
          height="44"
          rx="8"
          fill="#0E0E11"
          stroke="rgba(255,255,255,0.08)"
        />
        <text
          x="388"
          y="50"
          textAnchor="middle"
          fill="#E4E4E7"
          fontSize="11"
          fontWeight="500"
        >
          {m.graphic.usdcVault}
        </text>
        <text
          x="388"
          y="64"
          textAnchor="middle"
          fill="#34D399"
          fontSize="9.5"
        >
          {m.graphic.offCurve}
        </text>

        {/* Rejected Drain Caption */}
        <text
          x="220"
          y="122"
          textAnchor="middle"
          fill="#71717A"
          fontSize="10"
        >
          {m.graphic.rejectedCaption}
        </text>
      </svg>
    </div>
  );
}
