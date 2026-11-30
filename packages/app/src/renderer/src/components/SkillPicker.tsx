import { useState } from "react";
import type { SkillSummary } from "@agent-fleet/shared";

interface SkillPickerProps {
  id: string;
  label: string;
  skills: readonly SkillSummary[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
}

export function SkillPicker({ id, label, skills, chosen, onChange }: SkillPickerProps) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const isChosen = (skill: SkillSummary) => chosen.includes(skill.name);
  const visibleSkills = [...skills.filter(isChosen), ...skills.filter((skill) => !isChosen(skill) && `${skill.name} ${skill.description}`.toLowerCase().includes(query))];

  const toggle = (skillName: string) => onChange(chosen.includes(skillName) ? chosen.filter((candidate) => candidate !== skillName) : [...chosen, skillName]);

  return (
    <>
      <label htmlFor={id}>
        {label} <span className="muted">({chosen.length} chosen from {skills.length} installed in ~/.claude/skills)</span>
      </label>
      <input id={id} placeholder="Filter skills" value={filter} onChange={(event) => setFilter(event.target.value)} />
      <div className="skill-list" data-testid="skill-list">
        {visibleSkills.map((skill) => (
          <label key={skill.name} className={isChosen(skill) ? "skill-option on" : "skill-option"}>
            <input type="checkbox" checked={isChosen(skill)} onChange={() => toggle(skill.name)} />
            <span>
              <strong>{skill.name}</strong>
              <span className="muted clamp-2">{skill.description}</span>
            </span>
          </label>
        ))}
        {visibleSkills.length === 0 && <p className="muted">No skill matches.</p>}
      </div>
    </>
  );
}
