"use client";

export function LibraryLogo({ size = 38 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0 drop-shadow-xs"
      aria-hidden="true"
    >
      <rect width="64" height="64" rx="16" fill="#0F2942" />
      <path
        d="M16 20.5C16 18.8431 17.3431 17.5 19 17.5H28.5C30.433 17.5 32 19.067 32 21V45.5C32 43.8431 30.6569 42.5 29 42.5H19C17.3431 42.5 16 41.1569 16 39.5V20.5Z"
        fill="#F8FAFC"
      />
      <path
        d="M48 20.5C48 18.8431 46.6569 17.5 45 17.5H35.5C33.567 17.5 32 19.067 32 21V45.5C32 43.8431 33.3431 42.5 35 42.5H45C46.6569 42.5 48 41.1569 48 39.5V20.5Z"
        fill="#E2E8F0"
      />
      <path
        d="M24 27L32 14L40 27"
        stroke="#0D9488"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="24" cy="27" r="2.4" fill="#0F2942" />
      <circle cx="40" cy="27" r="2.4" fill="#0D9488" />
      <circle cx="32" cy="14" r="2.6" fill="#38BDF8" />
    </svg>
  );
}
