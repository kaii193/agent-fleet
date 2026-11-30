import { useState, type FormEvent } from "react";
import type { Project } from "@agent-fleet/shared";

interface NewRunFormProps {
  projects: readonly Project[];
  preferredProjectId: string | null;
  onCreateRun: (projectId: string, prompt: string) => Promise<void>;
}

export function NewRunForm({ projects, preferredProjectId, onCreateRun }: NewRunFormProps) {
  const [chosenProjectId, setChosenProjectId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const projectId = chosenProjectId || preferredProjectId || projects[0]?.id || "";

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

  if (projects.length === 0) return null;

  return (
    <form className="new-run" onSubmit={handleSubmit}>
      <div className="new-run-fields">
        <label htmlFor="run-project">Project</label>
        <select id="run-project" data-testid="run-project-select" value={projectId} onChange={(event) => setChosenProjectId(event.target.value)}>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </div>
      <div className="new-run-fields grow">
        <label htmlFor="run-prompt">Task for the agent</label>
        <textarea
          id="run-prompt"
          data-testid="run-prompt-input"
          rows={2}
          placeholder="What should the agent do?"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
      </div>
      <button className="primary" data-testid="create-run-button" type="submit" disabled={isSubmitting || !prompt.trim()}>
        Start run
      </button>
    </form>
  );
}
