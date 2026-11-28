export function ZnrLogo({
  className = "h-4 w-4",
}: {
  readonly className?: string;
}) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="4 4 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="8" y="8" width="16" height="3.4" rx="0.8" fill="currentColor" />
      <path
        d="M24 13.6L13.4 20.6H24V24H8V20.6L18.6 13.6Z"
        fill="currentColor"
      />
    </svg>
  );
}

export const AegisLogo = ZnrLogo;

