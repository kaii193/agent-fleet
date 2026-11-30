import { useState, type FormEvent } from "react";
import type { Project } from "@agent-fleet/shared";

interface NewRunFormProps {
  projects: readonly Project[];
  onCreateRun: (projectId: string, prompt: string) => Promise<void>;
}

export function NewRunForm({ projects, onCreateRun }: NewRunFormProps) {
  const [chosenProjectId, setChosenProjectId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const projectId = chosenProjectId || projects[0]?.id || "";

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    try {
      await onCreateRun(projectId, prompt);
      setPrompt("");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (projects.length === 0) {
    return (
      <section className="panel">
        <h2>New run</h2>
        <p className="muted">Add a project first.</p>
      </section>
    );
  }

  return (
    <section className="panel">
      <h2>New run</h2>
      <form className="stacked-form" onSubmit={handleSubmit}>
        <select data-testid="run-project-select" value={projectId} onChange={(event) => setChosenProjectId(event.target.value)}>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
        <textarea
          data-testid="run-prompt-input"
          rows={5}
          placeholder="What should the agent do?"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <button data-testid="create-run-button" type="submit" disabled={isSubmitting || !prompt.trim()}>
          Run
        </button>
      </form>
    </section>
  );
}
