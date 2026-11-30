import { useEffect, useState } from "react";
import type { Workspace, WorkspaceContext } from "@agent-fleet/shared";

interface ContextEditorProps {
  workspace: Workspace;
  onLoad: (workspaceId: string) => Promise<WorkspaceContext | null>;
  onSave: (workspaceId: string, content: string) => Promise<boolean>;
  onClose: () => void;
}

export function ContextEditor({ workspace, onLoad, onSave, onClose }: ContextEditorProps) {
  const [path, setPath] = useState("");
  const [draft, setDraft] = useState("");
  const [savedText, setSavedText] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    setIsLoading(true);
    onLoad(workspace.id).then((context) => {
      if (!isCurrent || !context) return;
      setPath(context.path);
      setDraft(context.content ?? "");
      setSavedText(context.content ?? "");
      setIsLoading(false);
    });
    return () => {
      isCurrent = false;
    };
  }, [workspace.id, onLoad]);

  const save = async () => {
    setIsSaving(true);
    if (await onSave(workspace.id, draft)) setSavedText(draft);
    setIsSaving(false);
  };

  const hasChanges = draft !== savedText;

  return (
    <aside className="drawer context-editor" data-testid="context-editor">
      <div className="drawer-top">
        <strong>{workspace.name} · AGENTS.md</strong>
        <button type="button" className="ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="muted wrap">{path || "Loading…"}</p>
      <p className="muted">Every agent in this workspace reads this before it starts. Describe how the repositories depend on each other.</p>
      <textarea
        data-testid="context-textarea"
        className="context-text"
        value={draft}
        disabled={isLoading}
        placeholder="# How these repositories fit together"
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="actions">
        <button type="button" className="primary" data-testid="save-context-button" disabled={!hasChanges || isSaving} onClick={save}>
          {isSaving ? "Saving…" : "Save AGENTS.md"}
        </button>
        {hasChanges && <span className="muted">Unsaved changes</span>}
      </div>
    </aside>
  );
}
