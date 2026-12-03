import type { ReactElement } from "react";

export type IconKind = "supervise" | "plan" | "dev" | "review" | "worker" | "pull-request";

const PATHS: Record<IconKind, ReactElement> = {
  supervise: (
    <>
      <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  plan: (
    <>
      <path d="M8 6h11M8 12h11M8 18h11" />
      <circle cx="4" cy="6" r="1" />
      <circle cx="4" cy="12" r="1" />
      <circle cx="4" cy="18" r="1" />
    </>
  ),
  dev: (
    <>
      <path d="M9 8l-5 4 5 4" />
      <path d="M15 8l5 4-5 4" />
      <path d="M13 5l-2 14" />
    </>
  ),
  review: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="M20 20l-4.5-4.5" />
      <path d="M8.5 11l1.8 1.8 3.2-3.3" />
    </>
  ),
  worker: (
    <>
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
      <circle cx="12" cy="12" r="3.5" />
    </>
  ),
  "pull-request": (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="19" r="2" />
      <path d="M6 7v10M18 17V10a3 3 0 0 0-3-3h-4" />
      <path d="M13 4.5L10.5 7 13 9.5" />
    </>
  ),
};

export function RoleIcon({ kind, size = 18 }: { kind: IconKind; size?: number }) {
  return (
    <span className={`role-icon role-icon-${kind}`} aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        {PATHS[kind]}
      </svg>
    </span>
  );
}
