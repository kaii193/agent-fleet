import { useState, type KeyboardEvent } from "react";
import type { SkillSummary } from "@agent-fleet/shared";
import { matchScore } from "../skill-match";

interface SkillPickerProps {
  id: string;
  label: string;
  skills: readonly SkillSummary[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
}

export function SkillPicker({ id, label, skills, chosen, onChange }: SkillPickerProps) {
  const [query, setQuery] = useState("");
  const shown = skills
    .map((skill) => ({ skill, score: matchScore(skill, query) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => Number(chosen.includes(right.skill.name)) - Number(chosen.includes(left.skill.name)) || right.score - left.score || left.skill.name.localeCompare(right.skill.name));

  const clearOnEscape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || !query) return;
    event.stopPropagation();
    setQuery("");
  };

  const toggle = (skillName: string) => onChange(chosen.includes(skillName) ? chosen.filter((candidate) => candidate !== skillName) : [...chosen, skillName]);

  return (
    <div className="skill-picker">
      <label htmlFor={id}>
        {label} <span className="muted">· {chosen.length} chosen of {skills.length} installed</span>
      </label>
      <input
        id={id}
        autoComplete="off"
        spellCheck={false}
        placeholder="Filter by name or what it does"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={clearOnEscape}
      />
      <div className="skill-list skill-checklist" data-testid="skill-list">
        {shown.map(({ skill }) => (
          <label key={skill.name} className={`skill-row${chosen.includes(skill.name) ? " is-chosen" : ""}`}>
            <input type="checkbox" checked={chosen.includes(skill.name)} onChange={() => toggle(skill.name)} />
            <span className="skill-row-text">
              <strong>{skill.name}</strong>
              <span className="muted clamp-1">{skill.description}</span>
            </span>
          </label>
        ))}
        {shown.length === 0 && <p className="muted">No skill matches “{query}”.</p>}
      </div>
    </div>
  );
}
