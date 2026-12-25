import type { Task } from "@agent-fleet/shared";
import { canMarkDoneElsewhere, isDoneElsewhere, mustEditBeforeResume } from "@agent-fleet/shared";
import type { ContextMenuItem } from "./components/ContextMenu";

export const DELETABLE_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog", "needs-input", "done", "failed", "rejected", "not-needed"]);

export const DONE_ELSEWHERE_LABEL = "Đã xong ở nơi khác";
export const CORRECT_DONE_ELSEWHERE_LABEL = "Sửa nơi đã xong";

export function doneElsewhereLabelOf(task: Task): string | null {
  if (isDoneElsewhere(task)) return CORRECT_DONE_ELSEWHERE_LABEL;
  return canMarkDoneElsewhere(task.stage) ? DONE_ELSEWHERE_LABEL : null;
}

export interface TaskMenuActions {
  open: (taskId: string) => void;
  start: (taskId: string) => void;
  hold: (taskId: string) => void;
  pass: (taskId: string) => void;
  markDoneElsewhere: (taskId: string) => void;
  archive: (taskId: string) => void;
  unarchive: (taskId: string) => void;
  openUrl: (url: string) => void;
  copy: (text: string) => void;
  remove: (taskId: string) => void;
}

export function canReopen(task: Task): boolean {
  if (task.stage !== "done" || !task.steps.some((step) => step.role === "dev")) return false;
  if (task.landings.some((landing) => landing.state === "merged" && landing.prUrl)) return false;
  const openPullRequests = task.landings.filter((landing) => landing.state === "open" && landing.prUrl);
  return openPullRequests.length === 1 && openPullRequests[0]?.projectId === task.homeProjectId;
}

export function buildTaskMenu(task: Task, actions: TaskMenuActions): ContextMenuItem[] {
  const items: ContextMenuItem[] = [{ label: "Open details", onSelect: () => actions.open(task.id) }];
  if (task.stage === "on-hold") items.push({ label: "Start", onSelect: () => actions.start(task.id) });
  if (task.stage === "backlog") items.push({ label: "Put on hold", onSelect: () => actions.hold(task.id) });
  if (mustEditBeforeResume(task)) items.push({ label: "Sửa task…", onSelect: () => actions.open(task.id) });
  else if (task.stage === "failed") items.push({ label: "Resume", onSelect: () => actions.start(task.id) });
  if (task.stage === "failed" && task.steps.length > 0) items.push({ label: "Pass → Done", onSelect: () => actions.pass(task.id) });
  const doneElsewhereLabel = doneElsewhereLabelOf(task);
  if (doneElsewhereLabel) items.push({ label: doneElsewhereLabel, onSelect: () => actions.markDoneElsewhere(task.id) });
  if (canReopen(task)) items.push({ label: "Reopen…", onSelect: () => actions.open(task.id) });
  if (task.stage === "done" && task.archivedAt) items.push({ label: "Unarchive", onSelect: () => actions.unarchive(task.id) });
  if (task.stage === "done" && !task.archivedAt) items.push({ label: "Archive", onSelect: () => actions.archive(task.id) });
  const pullRequest = task.landings.find((landing) => landing.prUrl)?.prUrl;
  if (pullRequest) items.push({ label: "Open pull request", onSelect: () => actions.openUrl(pullRequest), separatorBefore: true });
  if (task.source) items.push({ label: `Open issue #${task.source.number}`, onSelect: () => actions.openUrl(task.source?.url ?? ""), separatorBefore: !pullRequest });
  items.push({ label: "Copy task id", onSelect: () => actions.copy(task.id), separatorBefore: !pullRequest && !task.source });
  if (DELETABLE_STAGES.has(task.stage)) items.push({ label: "Delete task", onSelect: () => actions.remove(task.id), tone: "danger", separatorBefore: true });
  return items;
}
