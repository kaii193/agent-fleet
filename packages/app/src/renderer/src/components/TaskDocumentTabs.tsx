import { useState } from "react";
import type { Task, TaskDocument, TaskDocuments } from "@agent-fleet/shared";
import { Markdown } from "./Markdown";

type DocumentKey = Exclude<keyof TaskDocuments, "images">;

const TABS: ReadonlyArray<readonly [DocumentKey, string]> = [
  ["summary", "Tóm tắt"],
  ["plan", "Plan"],
  ["review", "QC"],
  ["diagnosis", "Diagnosis"],
  ["checks", "Checks"],
  ["pullRequest", "PR"],
  ["proof", "Proof"],
];

interface TaskDocumentTabsProps {
  task: Task;
  documents: TaskDocuments;
  onOpenFile: (path: string) => void;
}

function preferredTab(task: Task, available: readonly DocumentKey[]): DocumentKey | undefined {
  if (available.includes("summary")) return "summary";
  const wanted: DocumentKey[] = task.stage === "failed" ? ["diagnosis", "review"] : task.stage === "reviewing" || task.fixRunIds.length > 0 ? ["review"] : task.stage === "done" ? ["pullRequest", "proof"] : ["plan"];
  return wanted.find((key) => available.includes(key)) ?? available[0];
}

export function TaskDocumentTabs({ task, documents, onOpenFile }: TaskDocumentTabsProps) {
  const available = TABS.map(([key]) => key).filter((key) => documents[key] !== null && documents[key] !== undefined);
  const [chosen, setChosen] = useState<DocumentKey | null>(null);
  const active = chosen && available.includes(chosen) ? chosen : preferredTab(task, available);
  if (!active) return null;
  const document: TaskDocument | null = documents[active] ?? null;
  return (
    <section className="task-documents" data-testid="task-documents">
      <div className="tabs" role="tablist">
        {TABS.filter(([key]) => available.includes(key)).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={key === active} className={key === active ? "on" : ""} data-testid={`document-tab-${key}`} onClick={() => setChosen(key)}>
            {label}
          </button>
        ))}
      </div>
      {document && (
        <>
          <p className="task-document-path">
            <span className="muted wrap">{document.path}</span>
            <button type="button" className="ghost" data-testid="open-document-file" onClick={() => onOpenFile(document.path)}>
              Open file
            </button>
          </p>
          <Markdown text={document.content} testId={`task-document-${active}`} images={documents.images} />
        </>
      )}
    </section>
  );
}
