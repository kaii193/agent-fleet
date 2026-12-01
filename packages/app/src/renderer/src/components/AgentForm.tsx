import { useState, type FormEvent } from "react";
import type { AgentProfile, AgentRole, Project, SkillSummary } from "@agent-fleet/shared";
import { MODEL_OPTIONS } from "./models";
import { SkillPicker } from "./SkillPicker";

export interface AgentFormValues {
  name: string;
  role: AgentRole;
  model: string | null;
  skills: string[];
  instructions: string;
  projectIds: string[];
  commandAllowlist: string[];
}

interface AgentFormProps {
  agent: AgentProfile | null;
  skills: readonly SkillSummary[];
  projects: readonly Project[];
  onSubmit: (values: AgentFormValues) => Promise<boolean>;
  onDelete?: ((agentId: string) => Promise<boolean>) | undefined;
}

const AGENT_ROLES: readonly AgentRole[] = ["plan", "dev", "review", "supervise"];
const DEFAULT_MODEL_CHOICE = "";
const CUSTOM_MODEL_CHOICE = "custom";

const ROLE_HINTS: Record<AgentRole, string> = {
  plan: "Plan — reads the repositories and writes the plan. Cannot change code.",
  dev: "Develop — changes code in its own worktree, one repository at a time.",
  review: "Review — reads the diffs and writes the review. Cannot change code.",
  supervise: "Supervise — checks each backlog task is ready (goal + runnable proof) and judges its risk before it starts.",
};

export function AgentForm({ agent, skills, projects, onSubmit, onDelete }: AgentFormProps) {
  const [name, setName] = useState(agent?.name ?? "");
  const [role, setRole] = useState<AgentRole>(agent?.role ?? "dev");
  const initialModel = agent?.model ?? "";
  const isKnownModel = initialModel === "" || MODEL_OPTIONS.some((option) => option.alias === initialModel);
  const [modelChoice, setModelChoice] = useState(isKnownModel ? initialModel : CUSTOM_MODEL_CHOICE);
  const [customModel, setCustomModel] = useState(isKnownModel ? "" : initialModel);
  const model = modelChoice === CUSTOM_MODEL_CHOICE ? customModel : modelChoice;
  const [chosenSkills, setChosenSkills] = useState<string[]>(agent?.skills ?? []);
  const [projectIds, setProjectIds] = useState<string[]>(agent?.projectIds ?? []);
  const [instructions, setInstructions] = useState(agent?.instructions ?? "");
  const [allowedCommands, setAllowedCommands] = useState((agent?.commandAllowlist ?? []).join("\n"));
  const [isSubmitting, setIsSubmitting] = useState(false);

  const toggleProject = (projectId: string) =>
    setProjectIds((current) => (current.includes(projectId) ? current.filter((candidate) => candidate !== projectId) : [...current, projectId]));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    await onSubmit({
      name,
      role,
      model: model.trim() || null,
      skills: chosenSkills,
      instructions,
      projectIds: role === "dev" ? projectIds : [],
      commandAllowlist: allowedCommands.split("\n"),
    });
    setIsSubmitting(false);
  };

  return (
    <form className="new-run" onSubmit={submit} data-testid="agent-form">
      <label htmlFor="agent-name">Name</label>
      <input id="agent-name" data-testid="agent-name-input" autoFocus placeholder="e.g. MVP developer" value={name} onChange={(event) => setName(event.target.value)} />
      <label htmlFor="agent-role">Role</label>
      <select id="agent-role" data-testid="agent-role-select" value={role} onChange={(event) => setRole(AGENT_ROLES.find((candidate) => candidate === event.target.value) ?? role)}>
        {AGENT_ROLES.map((candidate) => (
          <option key={candidate} value={candidate}>
            {ROLE_HINTS[candidate]}
          </option>
        ))}
      </select>
      {role === "dev" && (
        <>
          <span className="field-label">
            Repositories <span className="muted">(this agent develops in these; leave empty for a general developer)</span>
          </span>
          <div className="chips" data-testid="agent-repos">
            {projects.map((project) => (
              <label key={project.id} className={projectIds.includes(project.id) ? "chip-toggle on" : "chip-toggle"}>
                <input type="checkbox" checked={projectIds.includes(project.id)} onChange={() => toggleProject(project.id)} />
                {project.name}
              </label>
            ))}
          </div>
        </>
      )}
      <label htmlFor="agent-model">Model</label>
      <select id="agent-model" data-testid="agent-model-select" value={modelChoice} onChange={(event) => setModelChoice(event.target.value)}>
        <option value={DEFAULT_MODEL_CHOICE}>Daemon default</option>
        {MODEL_OPTIONS.map((option) => (
          <option key={option.alias} value={option.alias}>
            {option.label} ({option.hint})
          </option>
        ))}
        <option value={CUSTOM_MODEL_CHOICE}>Custom model name…</option>
      </select>
      {modelChoice === CUSTOM_MODEL_CHOICE && (
        <input
          aria-label="Custom model name"
          data-testid="agent-model-custom"
          placeholder="e.g. claude-opus-5-5"
          value={customModel}
          onChange={(event) => setCustomModel(event.target.value)}
        />
      )}
      <SkillPicker id="agent-skill-filter" label="Own skills (workspace shared skills are added automatically)" skills={skills} chosen={chosenSkills} onChange={setChosenSkills} />
      <label htmlFor="agent-commands">
        Allowed commands <span className="muted">(one per line, e.g. pnpm test; the agent may run these and add arguments, nothing else)</span>
      </label>
      <textarea
        id="agent-commands"
        data-testid="agent-commands-input"
        rows={2}
        placeholder={"pnpm test\npnpm lint"}
        value={allowedCommands}
        onChange={(event) => setAllowedCommands(event.target.value)}
      />
      <label htmlFor="agent-instructions">Extra instructions</label>
      <textarea
        id="agent-instructions"
        rows={2}
        placeholder="Anything this agent should always do or avoid."
        value={instructions}
        onChange={(event) => setInstructions(event.target.value)}
      />
      <div className="modal-actions">
        {agent && onDelete && (
          <button type="button" className="ghost danger" data-testid="delete-agent-button" onClick={() => onDelete(agent.id)}>
            Delete agent
          </button>
        )}
        <button className="primary" type="submit" data-testid="save-agent-button" disabled={isSubmitting || !name.trim()}>
          Save agent
        </button>
      </div>
    </form>
  );
}
