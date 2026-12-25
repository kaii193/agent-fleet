import type { UpdateStatus } from "../../../ipc-contract";
import { updateButtonLabel } from "../update-text";

interface UpdateButtonProps {
  status: UpdateStatus;
  onOpen: () => void;
}

export function UpdateButton({ status, onOpen }: UpdateButtonProps) {
  const label = updateButtonLabel(status);
  if (!label) return null;
  return (
    <button type="button" className="primary update-button" data-testid="update-button" onClick={onOpen}>
      {label}
    </button>
  );
}
