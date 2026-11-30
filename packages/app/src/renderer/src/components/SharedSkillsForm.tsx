import { useState, type FormEvent } from "react";
import type { SkillSummary, Workspace } from "@agent-fleet/shared";
import { SkillPicker } from "./SkillPicker";

interface SharedSkillsFormProps {
  workspace: Workspace;
  skills: readonly SkillSummary[];
  onSubmit: (skills: string[]) => Promise<boolean>;
}

export function SharedSkillsForm({ workspace, skills, onSubmit }: SharedSkillsFormProps) {
  const [chosen, setChosen] = useState<string[]>(workspace.sharedSkills);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    await onSubmit(chosen);
    setIsSubmitting(false);
  };

  return (
    <form className="new-run" onSubmit={submit} data-testid="shared-skills-form">
      <p className="muted">Every agent working in a repository of {workspace.name} follows these skills, on top of its own.</p>
      <SkillPicker id="shared-skill-filter" label="Shared skills" skills={skills} chosen={chosen} onChange={setChosen} />
      <div className="modal-actions">
        <button className="primary" type="submit" data-testid="save-shared-skills-button" disabled={isSubmitting}>
          Save shared skills
        </button>
      </div>
    </form>
  );
}
