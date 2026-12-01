import { useState, type FormEvent } from "react";
import type { TeamFileStatus } from "@agent-fleet/shared";

interface TeamFileBarProps {
  status: TeamFileStatus;
  onSetPath: (path: string | null) => Promise<boolean>;
}

export function TeamFileBar({ status, onSetPath }: TeamFileBarProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [path, setPath] = useState(status.path ?? "");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onSetPath(path.trim() || null)) setIsEditing(false);
  };

  if (isEditing) {
    return (
      <form className="team-file-bar" onSubmit={submit} data-testid="team-file-form">
        <input aria-label="Team file path" placeholder="C:\GoFind\Projects\gofind-method\agent-fleet\team.json" value={path} onChange={(event) => setPath(event.target.value)} />
        <button type="submit" className="primary">
          Use this file
        </button>
        <button type="button" className="ghost" onClick={() => setIsEditing(false)}>
          Cancel
        </button>
      </form>
    );
  }

  return (
    <div className="team-file-bar" data-testid="team-file-bar">
      {status.path ? (
        <span>
          Team stored in <code>{status.path}</code>
          {status.loadedAt && <span className="muted"> · loaded {new Date(status.loadedAt).toLocaleString()}</span>}
        </span>
      ) : (
        <span className="muted">Team stored only on this machine. Point it at a file in git to review and share it.</span>
      )}
      {status.error && <span className="failure">{status.error}</span>}
      <button type="button" className="ghost" onClick={() => setIsEditing(true)}>
        {status.path ? "Change" : "Store in a file"}
      </button>
    </div>
  );
}
