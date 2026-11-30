import { useState, type FormEvent } from "react";
import type { AgentProfile, AgentRole, SkillSummary } from "@agent-fleet/shared";

export interface AgentFormValues {
  name: string;
  role: AgentRole;
  model: string | null;
  skills: string[];
  instructions: string;
}

interface AgentFormProps {
  agent: AgentProfile | null;
  skills: readonly SkillSummary[];
  onSubmit: (values: AgentFormValues) => Promise<boolean>;
}

const AGENT_ROLES: readonly AgentRole[] = ["plan", "dev", "review"];

const ROLE_HINTS: Record<AgentRole, string> = {
  plan: "Plan — reads the repositories and writes the plan. Cannot change code.",
  dev: "Develop — changes code in its own worktree, one repository at a time.",
  review: "Review — reads the diffs and writes the review. Cannot change code.",
};

export function AgentForm({ agent, skills, onSubmit }: AgentFormProps) {
  const [name, setName] = useState(agent?.name ?? "");
  const [role, setRole] = useState<AgentRole>(agent?.role ?? "dev");
  const [model, setModel] = useState(agent?.model ?? "");
  const [chosenSkills, setChosenSkills] = useState<string[]>(agent?.skills ?? []);
  const [instructions, setInstructions] = useState(agent?.instructions ?? "");
  const [skillFilter, setSkillFilter] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const filter = skillFilter.trim().toLowerCase();
  const isChosen = (skill: SkillSummary) => chosenSkills.includes(skill.name);
  const visibleSkills = [...skills.filter(isChosen), ...skills.filter((skill) => !isChosen(skill) && `${skill.name} ${skill.description}`.toLowerCase().includes(filter))];

  const toggleSkill = (skillName: string) =>
    setChosenSkills((current) => (current.includes(skillName) ? current.filter((candidate) => candidate !== skillName) : [...current, skillName]));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    await onSubmit({ name, role, model: model.trim() || null, skills: chosenSkills, instructions });
    setIsSubmitting(false);
  };

  return (
    <form className="new-run" onSubmit={submit} data-testid="agent-form">
      <label htmlFor="agent-name">Name</label>
      <input id="agent-name" data-testid="agent-name-input" autoFocus placeholder="e.g. Backend developer" value={name} onChange={(event) => setName(event.target.value)} />
      <label htmlFor="agent-role">Role</label>
      <select id="agent-role" data-testid="agent-role-select" value={role} onChange={(event) => setRole(AGENT_ROLES.find((candidate) => candidate === event.target.value) ?? role)}>
        {AGENT_ROLES.map((candidate) => (
          <option key={candidate} value={candidate}>
            {ROLE_HINTS[candidate]}
          </option>
        ))}
      </select>
      <label htmlFor="agent-model">Model</label>
      <input id="agent-model" placeholder="blank = daemon default (e.g. sonnet, opus)" value={model} onChange={(event) => setModel(event.target.value)} />
      <label htmlFor="agent-skill-filter">
        Skills <span className="muted">({chosenSkills.length} chosen from {skills.length} installed in ~/.claude/skills)</span>
      </label>
      <input id="agent-skill-filter" placeholder="Filter skills" value={skillFilter} onChange={(event) => setSkillFilter(event.target.value)} />
      <div className="skill-list" data-testid="skill-list">
        {visibleSkills.map((skill) => (
          <label key={skill.name} className={chosenSkills.includes(skill.name) ? "skill-option on" : "skill-option"}>
            <input type="checkbox" checked={chosenSkills.includes(skill.name)} onChange={() => toggleSkill(skill.name)} />
            <span>
              <strong>{skill.name}</strong>
              <span className="muted clamp-2">{skill.description}</span>
            </span>
          </label>
        ))}
        {visibleSkills.length === 0 && <p className="muted">No skill matches.</p>}
      </div>
      <label htmlFor="agent-instructions">Extra instructions</label>
      <textarea
        id="agent-instructions"
        rows={4}
        placeholder="Anything this agent should always do or avoid."
        value={instructions}
        onChange={(event) => setInstructions(event.target.value)}
      />
      <div className="modal-actions">
        <button className="primary" type="submit" data-testid="save-agent-button" disabled={isSubmitting || !name.trim()}>
          Save agent
        </button>
      </div>
    </form>
  );
}
