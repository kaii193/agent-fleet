import type { ChangedFile } from "../../changed-files";

export function ChangedFiles({ files }: { files: readonly ChangedFile[] }) {
  if (files.length === 0) return null;
  const hasManyRepositories = new Set(files.map(({ repository }) => repository)).size > 1;
  return (
    <div className="changed-files" data-testid="changed-files">
      <strong>{files.length} file cần bạn xem:</strong>
      <ul>
        {files.map(({ key, path, repository, action, conclusion }) => (
          <li key={key} data-testid="changed-file">
            <code>{hasManyRepositories ? `${repository}: ${path}` : path}</code> · {action} · <span className="muted">{conclusion}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
