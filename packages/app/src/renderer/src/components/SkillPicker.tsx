import { useState, type KeyboardEvent } from "react";
import type { SkillSummary } from "@agent-fleet/shared";

interface SkillPickerProps {
  id: string;
  label: string;
  skills: readonly SkillSummary[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
}

const MAX_SUGGESTIONS = 8;

export function SkillPicker({ id, label, skills, chosen, onChange }: SkillPickerProps) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const suggestions = needle
    ? skills.filter((skill) => !chosen.includes(skill.name) && `${skill.name} ${skill.description}`.toLowerCase().includes(needle)).slice(0, MAX_SUGGESTIONS)
    : [];

  const clearOnEscape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || !query) return;
    event.stopPropagation();
    setQuery("");
  };

  const add = (skillName: string) => {
    onChange([...chosen, skillName]);
    setQuery("");
  };

  return (
    <>
      <label htmlFor={id}>{label}</label>
      <div className="chips" data-testid="chosen-skills">
        {chosen.length === 0 && <span className="muted">None yet</span>}
        {chosen.map((skillName) => (
          <button
            type="button"
            key={skillName}
            className="chip chip-removable"
            title="Remove"
            onClick={() => onChange(chosen.filter((candidate) => candidate !== skillName))}
          >
            {skillName} ×
          </button>
        ))}
      </div>
      <div className="skill-search">
        <input
          id={id}
          autoComplete="off"
          placeholder={`Search ${skills.length} installed skills to add`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={clearOnEscape}
        />
        {needle && (
          <div className="skill-list skill-dropdown" data-testid="skill-list">
            {suggestions.map((skill) => (
              <button type="button" key={skill.name} className="skill-option" onClick={() => add(skill.name)}>
                <strong>{skill.name}</strong>
                <span className="muted clamp-2">{skill.description}</span>
              </button>
            ))}
            {suggestions.length === 0 && <p className="muted">No skill matches.</p>}
          </div>
        )}
      </div>
    </>
  );
}
