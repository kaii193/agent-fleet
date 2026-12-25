import { skillFailuresOf, type SkillsReport } from "@agent-fleet/shared";

interface SkillsNoticeProps {
  report: SkillsReport | undefined;
}

export function SkillsFailureNotice({ report }: SkillsNoticeProps) {
  const failures = skillFailuresOf(report?.skills ?? []);
  if (!report || (failures.length === 0 && !report.error)) return null;
  return (
    <div className="error-banner" role="alert" data-testid="skills-failure">
      <div className="skills-notice">
        <strong>Agent Fleet could not install its skills, so agents may work without them.</strong>
        {report.error && (
          <span>
            Folder <code>{report.directory}</code>: {report.error}
          </span>
        )}
        {failures.map(({ names, reason }) => (
          <span key={names[0]}>
            {names.join(", ")} in <code>{report.directory}</code>: {reason}
          </span>
        ))}
        <span>Make the folder writable, then restart Agent Fleet.</span>
      </div>
    </div>
  );
}

interface KeptSkillsProps {
  names: readonly string[];
  directory: string;
}

function EditedSkills({ names, directory }: KeptSkillsProps) {
  if (names.length === 0) return null;
  if (names.length === 1) {
    return (
      <span>
        You changed <strong>{names[0]}</strong>, so Agent Fleet kept your version. A new version is available: delete <code>{`${directory}\\${names[0]}`}</code> and restart Agent Fleet to take it.
      </span>
    );
  }
  return (
    <span>
      You changed <strong>{names.join(", ")}</strong>, so Agent Fleet kept your versions. New versions are available: to take one, delete the folder with its name in <code>{directory}</code> and restart Agent Fleet.
    </span>
  );
}

function UnknownSkills({ names, directory }: KeptSkillsProps) {
  if (names.length === 0) return null;
  if (names.length === 1) {
    return (
      <span>
        Agent Fleet cannot tell whether <strong>{names[0]}</strong> was changed, so it kept the existing copy. A new version is available: delete <code>{`${directory}\\${names[0]}`}</code> and restart Agent Fleet to take it.
      </span>
    );
  }
  return (
    <span>
      Agent Fleet cannot tell whether <strong>{names.join(", ")}</strong> were changed, so it kept the existing copies. New versions are available: to take one, delete the folder with its name in <code>{directory}</code> and restart Agent Fleet.
    </span>
  );
}

export function SkillUpdatesNotice({ report }: SkillsNoticeProps) {
  const kept = report?.skills.filter((skill) => skill.state === "edited" && skill.hasNewVersion) ?? [];
  if (!report || kept.length === 0) return null;
  const editedNames = kept.filter((skill) => !skill.isOriginUnknown).map((skill) => skill.name);
  const unknownNames = kept.filter((skill) => skill.isOriginUnknown).map((skill) => skill.name);
  return (
    <div className="notice-banner" role="status" data-testid="skill-updates">
      <div className="skills-notice">
        <EditedSkills names={editedNames} directory={report.directory} />
        <UnknownSkills names={unknownNames} directory={report.directory} />
      </div>
    </div>
  );
}
