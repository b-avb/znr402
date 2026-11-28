import { ImageResponse } from "next/og";

export const size = {
  width: 180,
  height: 180,
};

export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0B0B0D",
        }}
      >
        <svg
          width="180"
          height="180"
          viewBox="0 0 32 32"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <rect x="8" y="8" width="16" height="3.4" rx="0.8" fill="#34D399" />
          <path
            d="M24 13.6L13.4 20.6H24V24H8V20.6L18.6 13.6Z"
            fill="#F4F4F5"
          />
        </svg>
      </div>
    ),
    {
      ...size,
    },
  );
}
