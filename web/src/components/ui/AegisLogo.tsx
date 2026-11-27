export function AegisLogo({ className = "h-4 w-4" }: { readonly className?: string }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M10 2L3.5 4.8V9.8C3.5 13.9 6.3 17.3 10 18.4C13.7 17.3 16.5 13.9 16.5 9.8V4.8L10 2Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M7.5 10.2L9.3 12L12.8 8.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
