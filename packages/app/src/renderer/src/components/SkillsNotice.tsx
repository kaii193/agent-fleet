import { skillFailuresOf, skillUpdatesOf, type SkillsReport, type SkillUpdate } from "@agent-fleet/shared";

interface SkillsNoticeProps {
  report: SkillsReport | undefined;
}

function RestartDaemonStep() {
  return (
    <>
      press <strong>"Khởi động lại daemon"</strong> in the Agents tab
    </>
  );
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
        <span>
          Make the folder writable, then <RestartDaemonStep />.
        </span>
      </div>
    </div>
  );
}

interface KeptSkillsProps {
  update: SkillUpdate;
  directory: string;
}

function KeptReason({ names, isOriginUnknown }: Pick<SkillUpdate, "names" | "isOriginUnknown">) {
  const isOne = names.length === 1;
  const list = <strong>{names.join(", ")}</strong>;
  if (isOriginUnknown) {
    return (
      <>
        Agent Fleet cannot tell whether {list} {isOne ? "was" : "were"} changed, so it kept the existing {isOne ? "copy" : "copies"}.
      </>
    );
  }
  return (
    <>
      You changed {list}, so Agent Fleet kept your {isOne ? "version" : "versions"}.
    </>
  );
}

function ReinstallStep({ isReinstalledOnStart }: Pick<SkillUpdate, "isReinstalledOnStart">) {
  if (isReinstalledOnStart) {
    return (
      <>
        {" "}
        and <RestartDaemonStep />
      </>
    );
  }
  return (
    <>
      , then run <code>node scripts/install.mjs</code> in the Agent Fleet repository
    </>
  );
}

function KeptSkills({ update, directory }: KeptSkillsProps) {
  const { names, isReinstalledOnStart } = update;
  if (names.length === 1) {
    return (
      <span>
        <KeptReason {...update} /> A new version is available: delete <code>{`${directory}\\${names[0]}`}</code>
        <ReinstallStep isReinstalledOnStart={isReinstalledOnStart} /> to take it.
      </span>
    );
  }
  return (
    <span>
      <KeptReason {...update} /> New versions are available: to take one, delete the folder with its name in <code>{directory}</code>
      <ReinstallStep isReinstalledOnStart={isReinstalledOnStart} />.
    </span>
  );
}

export function SkillUpdatesNotice({ report }: SkillsNoticeProps) {
  const updates = report ? skillUpdatesOf(report) : [];
  if (!report || updates.length === 0) return null;
  return (
    <div className="notice-banner" role="status" data-testid="skill-updates">
      <div className="skills-notice">
        {updates.map((update) => (
          <KeptSkills key={update.names[0]} update={update} directory={report.directory} />
        ))}
      </div>
    </div>
  );
}
