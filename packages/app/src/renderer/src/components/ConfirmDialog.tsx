import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

export interface ConfirmRequest {
  title: string;
  message: string;
  items?: readonly string[];
  confirmLabel: string;
  tone: "default" | "danger";
}

interface PendingConfirm extends ConfirmRequest {
  resolve: (isConfirmed: boolean) => void;
}

interface Confirmation {
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  cancel: () => void;
  dialog: ReactElement | null;
}

export function useConfirm(): Confirmation {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const confirm = useCallback((request: ConfirmRequest) => new Promise<boolean>((resolve) => setPending({ ...request, resolve })), []);
  const settle = useCallback(
    (isConfirmed: boolean) => {
      pending?.resolve(isConfirmed);
      setPending(null);
    },
    [pending],
  );
  const cancel = useCallback(() => settle(false), [settle]);
  return { confirm, cancel, dialog: pending ? <ConfirmDialog request={pending} onSettle={settle} /> : null };
}

function ConfirmDialog({ request, onSettle }: { request: ConfirmRequest; onSettle: (isConfirmed: boolean) => void }) {
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    confirmButton.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      onSettle(false);
    };
    window.addEventListener("keydown", closeOnEscape, true);
    return () => window.removeEventListener("keydown", closeOnEscape, true);
  }, [onSettle]);

  return (
    <div className="modal-backdrop confirm-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onSettle(false)}>
      <div className={`confirm-dialog tone-${request.tone}`} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" data-testid="confirm-dialog">
        <h2 id="confirm-title">{request.title}</h2>
        <p>{request.message}</p>
        {request.items && request.items.length > 0 && (
          <ul className="confirm-items">
            {request.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
        <div className="confirm-actions">
          <button type="button" data-testid="confirm-cancel" onClick={() => onSettle(false)}>
            Cancel
          </button>
          <button type="button" ref={confirmButton} className={request.tone === "danger" ? "danger-solid" : "primary"} data-testid="confirm-ok" onClick={() => onSettle(true)}>
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
