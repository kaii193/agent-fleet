import type { ReactNode } from "react";

interface DetailSectionProps {
  title: string;
  count?: number;
  testId: string;
  children: ReactNode;
}

export function DetailSection({ title, count, testId, children }: DetailSectionProps) {
  return (
    <details className="detail-section" data-testid={testId}>
      <summary>
        <span className="detail-section-title">{title}</span>
        {count !== undefined && <span className="muted"> ({count})</span>}
      </summary>
      <div className="detail-section-body">{children}</div>
    </details>
  );
}
