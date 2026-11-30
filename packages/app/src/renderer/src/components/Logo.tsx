export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--ink)" />
      <path d="M9 21 L16 10 L23 21" fill="none" stroke="var(--running)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 25 L10 19" fill="none" stroke="var(--bg)" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M26 25 L22 19" fill="none" stroke="var(--bg)" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="16" cy="22.5" r="2" fill="var(--bg)" />
    </svg>
  );
}
