import { ImageResponse } from "next/og";

export const alt =
  "ZNR402 — On-Chain Surge-Clamping Firewall for Autonomous AI Agents on Solana";

export const size = {
  width: 1200,
  height: 630,
};

export const contentType = "image/png";

const FONT_URLS = {
  interRegular:
    "https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-400-normal.ttf",
  interSemiBold:
    "https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-600-normal.ttf",
  jetbrainsMono:
    "https://cdn.jsdelivr.net/fontsource/fonts/jetbrains-mono@latest/latin-500-normal.ttf",
} as const;

async function fetchFontSafe(url: string): Promise<ArrayBuffer | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!response.ok) return null;
    return await response.arrayBuffer();
  } catch {
    return null;
  }
}

export default async function OpenGraphImage() {
  const [interRegular, interSemiBold, jetbrainsMono] = await Promise.all([
    fetchFontSafe(FONT_URLS.interRegular),
    fetchFontSafe(FONT_URLS.interSemiBold),
    fetchFontSafe(FONT_URLS.jetbrainsMono),
  ]);

  const fonts: NonNullable<ConstructorParameters<typeof ImageResponse>[1]>["fonts"] =
    [];

  if (interRegular) {
    fonts.push({
      name: "Inter",
      data: interRegular,
      weight: 400,
      style: "normal",
    });
  }
  if (interSemiBold) {
    fonts.push({
      name: "Inter",
      data: interSemiBold,
      weight: 600,
      style: "normal",
    });
  }
  if (jetbrainsMono) {
    fonts.push({
      name: "JetBrains Mono",
      data: jetbrainsMono,
      weight: 500,
      style: "normal",
    });
  }

  const sansFamily = interRegular || interSemiBold ? "Inter" : "sans-serif";
  const monoFamily = jetbrainsMono ? "JetBrains Mono" : "monospace";

  return new ImageResponse(
    (
      <div
        style={{
          width: "1200px",
          height: "630px",
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#0B0B0D",
          color: "#F4F4F5",
          fontFamily: sansFamily,
          padding: "45px 53px",
        }}
      >
        {/* Outer Architectural Frame (Single Hairline Grid, Zero Nested Cards) */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            border: "1px solid rgba(255, 255, 255, 0.09)",
            backgroundColor: "#08080A",
          }}
        >
          {/* Top Bar */}
          <div
            style={{
              height: "68px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "0 36px",
              borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "14px",
              }}
            >
              <svg
                width="28"
                height="28"
                viewBox="4 4 24 24"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <rect
                  x="8"
                  y="8"
                  width="16"
                  height="3.4"
                  rx="0.8"
                  fill="#FAFAFA"
                />
                <path
                  d="M24 13.6L13.4 20.6H24V24H8V20.6L18.6 13.6Z"
                  fill="#FAFAFA"
                />
              </svg>
              <span
                style={{
                  fontSize: "20px",
                  fontWeight: 600,
                  letterSpacing: "-0.02em",
                  color: "#FAFAFA",
                }}
              >
                ZNR402
              </span>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "10px",
                fontFamily: monoFamily,
                fontSize: "13px",
                color: "#A1A1AA",
                letterSpacing: "0.02em",
              }}
            >
              <div
                style={{
                  width: "7px",
                  height: "7px",
                  borderRadius: "999px",
                  backgroundColor: "#34D399",
                }}
              />
              <span>SOLANA DEVNET</span>
              <span style={{ color: "#52525B" }}>/</span>
              <span>HTTP 402</span>
              <span style={{ color: "#52525B" }}>/</span>
              <span style={{ color: "#E4E4E7" }}>@znr402/mcp</span>
            </div>
          </div>

          {/* Center Split Workspace */}
          <div
            style={{
              display: "flex",
              flex: 1,
              backgroundColor: "#0B0B0D",
            }}
          >
            {/* Left Editorial Column (Exact 2/3 of 1092px inner grid = 728px) */}
            <div
              style={{
                width: "728px",
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                padding: "0 44px",
                borderRight: "1px solid rgba(255, 255, 255, 0.08)",
              }}
            >
              <div
                style={{
                  fontFamily: monoFamily,
                  fontSize: "13px",
                  letterSpacing: "0.14em",
                  color: "#71717A",
                  marginBottom: "20px",
                }}
              >
                KEYLESS RUST PDA FIREWALL
              </div>

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  fontSize: "54px",
                  fontWeight: 600,
                  lineHeight: 1.08,
                  letterSpacing: "-0.035em",
                  color: "#FAFAFA",
                  marginBottom: "24px",
                }}
              >
                <span>On-chain surge clamp</span>
                <span style={{ color: "#A1A1AA" }}>for AI agent wallets.</span>
              </div>

              <div
                style={{
                  fontSize: "20px",
                  fontWeight: 400,
                  lineHeight: 1.48,
                  color: "#A1A1AA",
                  maxWidth: "580px",
                }}
              >
                Deterministic Solana validator checks stopping prompt-injection
                drains across autonomous x402 settlements.
              </div>
            </div>

            {/* Right Focal Monolith: Pure Linear Mono Split-Clamp Z (364px x 406px) */}
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                position: "relative",
                backgroundColor: "#09090B",
              }}
            >
              {/* Centered Crosshair Axis Lines */}
              <div
                style={{
                  position: "absolute",
                  top: "0",
                  bottom: "0",
                  left: "182px",
                  width: "1px",
                  backgroundColor: "rgba(255, 255, 255, 0.04)",
                }}
              />
              <div
                style={{
                  position: "absolute",
                  left: "0",
                  right: "0",
                  top: "203px",
                  height: "1px",
                  backgroundColor: "rgba(255, 255, 255, 0.04)",
                }}
              />

              <div
                style={{
                  fontFamily: monoFamily,
                  fontSize: "11px",
                  letterSpacing: "0.12em",
                  color: "#71717A",
                  marginBottom: "18px",
                }}
              >
                MAX_PER_TX CEILING
              </div>

              <svg
                width="164"
                height="164"
                viewBox="0 0 32 32"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <rect
                  x="1"
                  y="1"
                  width="30"
                  height="30"
                  rx="7"
                  fill="#0B0B0D"
                  stroke="#FFFFFF"
                  strokeOpacity="0.18"
                  strokeWidth="0.75"
                />
                <rect
                  x="8"
                  y="8"
                  width="16"
                  height="3.4"
                  rx="0.8"
                  fill="#FAFAFA"
                />
                <path
                  d="M24 13.6L13.4 20.6H24V24H8V20.6L18.6 13.6Z"
                  fill="#FAFAFA"
                />
              </svg>

              <div
                style={{
                  fontFamily: monoFamily,
                  fontSize: "12px",
                  color: "#A1A1AA",
                  marginTop: "18px",
                  letterSpacing: "0.03em",
                }}
              >
                isOnCurve: false
              </div>
            </div>
          </div>

          {/* Bottom Hairline Telemetry Strip */}
          <div
            style={{
              height: "64px",
              display: "flex",
              alignItems: "stretch",
              borderTop: "1px solid rgba(255, 255, 255, 0.08)",
              backgroundColor: "#08080A",
              fontFamily: monoFamily,
              fontSize: "13px",
            }}
          >
            <div
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 28px",
                borderRight: "1px solid rgba(255, 255, 255, 0.08)",
              }}
            >
              <span style={{ color: "#71717A" }}>PROGRAM</span>
              <span style={{ color: "#E4E4E7" }}>3LPrRgo2...H5LUWB</span>
            </div>

            <div
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 28px",
                borderRight: "1px solid rgba(255, 255, 255, 0.08)",
              }}
            >
              <span style={{ color: "#71717A" }}>CUSTODY</span>
              <span style={{ color: "#E4E4E7" }}>Off-Curve PDA (0 Keys)</span>
            </div>

            <div
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 28px",
              }}
            >
              <span style={{ color: "#71717A" }}>DEFENSE</span>
              <span style={{ color: "#E4E4E7" }}>CPI x402 + Quarantine</span>
            </div>
          </div>
        </div>
      </div>
    ),
    {
      ...size,
      ...(fonts.length > 0 ? { fonts } : {}),
    },
  );
}
