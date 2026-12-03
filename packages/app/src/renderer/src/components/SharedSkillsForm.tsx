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
      <p className="muted">
        Every agent that works in a {workspace.name} repository loads these skills before it starts, on top of the skills on its own card. Keep the list short: each skill is read on every run and
        costs tokens. Today gf-start-coding holds the coding standards all agents follow.
      </p>
      <SkillPicker id="shared-skill-filter" label="Skills for every agent" skills={skills} chosen={chosen} onChange={setChosen} />
      <div className="modal-actions">
        <button className="primary" type="submit" data-testid="save-shared-skills-button" disabled={isSubmitting}>
          Save shared skills
        </button>
      </div>
    </form>
  );
}
