import { useCallback, useEffect, useReducer, useState, type CSSProperties, type MouseEvent } from "react";
import { personTodoText, type AgentProfile, type DaemonInfo, type DaemonNotification, type PullRequestReview, type Run, type Task, type TaskCardNote, type TaskDocuments, type WorkspaceContext } from "@agent-fleet/shared";
import { appReducer, INITIAL_APP_STATE, type AppAction, type BoardFilter, type BoardView, type ContextStatus } from "./app-state";
import { AgentsView } from "./components/AgentsView";
import { AttentionList } from "./components/AttentionList";
import { ContextEditor } from "./components/ContextEditor";
import { DoneElsewhereForm, type DoneElsewhereReference } from "./components/DoneElsewhereForm";
import { FeatureStrip } from "./components/FeatureStrip";
import { Modal } from "./components/Modal";
import { NewRunForm } from "./components/NewRunForm";
import { NewTaskForm, type TaskDraft } from "./components/NewTaskForm";
import { RunDetail } from "./components/RunDetail";
import { TaskDetail } from "./components/TaskDetail";
import { ActivityPanel } from "./components/ActivityPanel";
import { TasksView } from "./components/TasksView";
import { StoragePanel } from "./components/StoragePanel";
import { holdGroupFor, startGroupFor } from "./task-groups";
import { readSavedFilter, readSavedText, readSavedView, saveFilter, saveItem, saveView } from "./view-memory";
import { readSavedRailWidth } from "./rail-width";
import { RailResizer } from "./components/RailResizer";
import { appendUnseen, LiveUpdates } from "./live-updates";
import { TaskList } from "./components/TaskList";
import { groupByTask, listActiveAgents } from "./active-agents";
import { attentionItemsOf, settlingKeysOf, type AttentionItem } from "./attention";
import type { BoardContext } from "./board-groups";
import { collectPullRequestData, type SetupTarget } from "./board-pull-requests";
import { readNotificationChoice, saveNotificationChoice } from "./notification-choice";
import { useAttention } from "./use-attention";
import { TeamView } from "./components/TeamView";
import { SkillsFailureNotice, SkillUpdatesNotice } from "./components/SkillsNotice";
import { StatsBar } from "./components/StatsBar";
import { ThemeSelect } from "./components/ThemeSelect";
import { UpdateButton } from "./components/UpdateButton";
import { UpdateDialog } from "./components/UpdateDialog";
import { WorkspaceBoard } from "./components/WorkspaceBoard";
import { WorkspaceRail } from "./components/WorkspaceRail";
import { applyBoardFilter, groupProjectsByWorkspace, selectAttentionRuns, type WorkspaceGroup } from "./console-model";
import { callDaemon } from "./daemon-api";
import { filterByFeature, listFeatures, type FeatureFilter } from "./feature-tasks";
import type { TaskEdit } from "./task-edit";
import { splitArchived } from "./task-archive";
import { ContextMenu, type ContextMenuState } from "./components/ContextMenu";
import { useConfirm } from "./components/ConfirmDialog";
import { useUpdate } from "./use-update";
import { buildTaskMenu, DONE_ELSEWHERE_LABEL, doneElsewhereLabelOf } from "./task-menu";
import { NotificationSwitch } from "./components/NotificationSwitch";
import { PullRequestsView, type FocusedPullRequest } from "./components/PullRequestsView";
import { WorkersView } from "./components/WorkersView";
import { filterByTime, TIME_RANGE_LABELS, toDateInput, type CustomRange, type TimeRange } from "./task-time";

const CLOCK_TICK_MS = 15_000;
const TASK_LAYOUT_KEY = "agent-fleet.task-layout";
const ALL_FEATURES = "all";
const STANDALONE_TASKS = "standalone";
const FEATURE_FILTER_KEY = "agent-fleet.feature-filter";
const TIME_RANGE_KEY = "agent-fleet.time-range";
const CUSTOM_FROM_KEY = "agent-fleet.time-from";
const CUSTOM_TO_KEY = "agent-fleet.time-to";
const TASK_RESCUER_ID = "task-rescuer";
const PR_REVIEWER_ID = "pr-reviewer";
const DAEMON_INFO_REFRESH_MS = 60_000;
const VIEWS: ReadonlyArray<[BoardView, string]> = [
  ["fleet", "Runs"],
  ["tasks", "Tasks"],
  ["prs", "PRs"],
  ["workers", "Workers"],
  ["agents", "Agents"],
  ["workflows", "Workflows"],
];

function toAction(notification: DaemonNotification): AppAction {
  if (notification.notification === "run-updated") return { type: "run-updated", run: notification.run };
  if (notification.notification === "task-updated") return { type: "task-updated", task: notification.task };
  if (notification.notification === "task-deleted") return { type: "task-deleted", taskId: notification.taskId, runIds: notification.runIds };
  if (notification.notification === "pull-request-reviews-updated") return { type: "pull-request-reviews-loaded", reviews: notification.reviews };
  return { type: "run-event-received", runId: notification.runId, event: notification.event };
}

function isStateUpdate(action: AppAction): boolean {
  return action.type !== "run-event-received";
}

type FormDialogState = "closed" | "open" | "set-aside";

function setAsideWhenOpen(dialog: FormDialogState): FormDialogState {
  return dialog === "open" ? "set-aside" : dialog;
}

function keepOpen(): void {}

function ignoreUntilConnected(): void {}

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function doesRescuerAct(daemonInfo: DaemonInfo | null): boolean {
  if (!daemonInfo) return true;
  return daemonInfo.workers.some((worker) => worker.id === TASK_RESCUER_ID && worker.isEnabled && worker.mode === "merge");
}

function describeBoardTitle(filter: BoardFilter, groups: readonly WorkspaceGroup[]): string {
  if (filter.kind === "all") return "All Workspaces";
  const group = groups[0];
  if (!group) return "Nothing selected";
  const workspaceName = group.workspace?.name ?? "Not in a workspace";
  if (filter.kind === "workspace") return workspaceName;
  return `${workspaceName} / ${group.members[0]?.project.name ?? ""}`;
}

async function fetchWorkspaces(): Promise<AppAction> {
  const workspaces = await callDaemon("listWorkspaces", {});
  const contexts = await Promise.all(workspaces.map((workspace) => callDaemon("getWorkspaceContext", { workspaceId: workspace.id })));
  const contextStatus: Record<string, ContextStatus> = Object.fromEntries(
    workspaces.map((workspace, index) => [workspace.id, { path: contexts[index]?.path ?? "", hasContent: Boolean(contexts[index]?.content?.trim()) }]),
  );
  return { type: "workspaces-loaded", workspaces, contextStatus };
}

export function App() {
  const [state, dispatch] = useReducer(appReducer, INITIAL_APP_STATE, (initial) => ({ ...initial, view: readSavedView(initial.view), filter: readSavedFilter(initial.filter) }));
  const [refreshCount, setRefreshCount] = useState(0);
  const [railWidth, setRailWidth] = useState(readSavedRailWidth);
  const [taskLayout, setTaskLayout] = useState<"board" | "list">(() => {
    try {
      return window.localStorage.getItem(TASK_LAYOUT_KEY) === "list" ? "list" : "board";
    } catch {
      return "board";
    }
  });
  const chooseTaskLayout = (layout: "board" | "list") => {
    setTaskLayout(layout);
    try {
      window.localStorage.setItem(TASK_LAYOUT_KEY, layout);
    } catch {
      // Remembering the layout is a convenience: without storage the board shows by default.
    }
  };
  const [areNotificationsOn, setAreNotificationsOn] = useState(readNotificationChoice);
  const changeNotifications = (areOn: boolean) => {
    setAreNotificationsOn(areOn);
    saveNotificationChoice(areOn);
  };
  const [focusedPullRequest, setFocusedPullRequest] = useState<FocusedPullRequest | null>(null);
  const chooseView = (view: BoardView) => {
    setFocusedPullRequest(null);
    dispatch({ type: "view-changed", view });
  };
  const [agentProfiles, setAgentProfiles] = useState<AgentProfile[]>([]);
  const [featureFilterValue, setFeatureFilterValue] = useState(() => readSavedText(FEATURE_FILTER_KEY, (value): value is string => value.length > 0, ALL_FEATURES));
  const [timeRange, setTimeRange] = useState<TimeRange>(() => readSavedText(TIME_RANGE_KEY, (value): value is TimeRange => value in TIME_RANGE_LABELS, "all"));

  useEffect(() => saveView(state.view), [state.view]);
  useEffect(() => saveFilter(state.filter), [state.filter]);
  useEffect(() => {
    if (state.projects.length === 0) return;
    const { filter } = state;
    const isKnown = filter.kind === "all" || (filter.kind === "project" ? state.projects.some((project) => project.id === filter.id) : state.workspaces.some((workspace) => workspace.id === filter.id));
    if (!isKnown && (filter.kind === "project" || state.workspaces.length > 0)) dispatch({ type: "filter-changed", filter: { kind: "all" } });
  }, [state.filter, state.projects, state.workspaces]);
  useEffect(() => saveItem(FEATURE_FILTER_KEY, featureFilterValue), [featureFilterValue]);
  useEffect(() => saveItem(TIME_RANGE_KEY, timeRange), [timeRange]);
  const [customRange, setCustomRange] = useState<CustomRange>(() => {
    const today = toDateInput(new Date());
    return { from: readSavedText(CUSTOM_FROM_KEY, (value): value is string => /^\d{4}-\d{2}-\d{2}$/.test(value), today), to: readSavedText(CUSTOM_TO_KEY, (value): value is string => /^\d{4}-\d{2}-\d{2}$/.test(value), today) };
  });
  useEffect(() => {
    saveItem(CUSTOM_FROM_KEY, customRange.from);
    saveItem(CUSTOM_TO_KEY, customRange.to);
  }, [customRange]);
  const [newRunDialog, setNewRunDialog] = useState<FormDialogState>("closed");
  const closeNewRun = useCallback(() => setNewRunDialog("closed"), []);
  const [newTaskDialog, setNewTaskDialog] = useState<FormDialogState>("closed");
  const closeNewTask = useCallback(() => setNewTaskDialog("closed"), []);
  const [doneElsewhereTaskId, setDoneElsewhereTaskId] = useState<string | null>(null);
  const closeDoneElsewhere = useCallback(() => setDoneElsewhereTaskId(null), []);
  const now = useNow();

  const reportError = useCallback((error: unknown) => {
    dispatch({ type: "error-raised", message: error instanceof Error ? error.message : String(error) });
  }, []);

  const [liveUpdates] = useState(() => new LiveUpdates<AppAction>());
  const applyAnswer = useCallback(
    async <Answer,>(request: () => Promise<Answer>, toActions: (answer: Answer) => AppAction[]): Promise<Answer> => {
      const { answer, updatesSinceRequest } = await liveUpdates.waitFor(request);
      [...toActions(answer), ...updatesSinceRequest.filter(isStateUpdate)].forEach(dispatch);
      return answer;
    },
    [liveUpdates],
  );
  const applyTask = (request: () => Promise<Task>) => applyAnswer(request, (task) => [{ type: "task-updated", task }]);
  const applyTasks = (request: () => Promise<Task[]>) => applyAnswer(request, (tasks) => tasks.map((task) => ({ type: "task-updated", task })));
  const applyRun = (request: () => Promise<Run>) => applyAnswer(request, (run) => [{ type: "run-updated", run }]);
  const applyReviews = useCallback((request: () => Promise<PullRequestReview[]>) => applyAnswer(request, (reviews) => [{ type: "pull-request-reviews-loaded", reviews }]), [applyAnswer]);

  const showNotice = useCallback((message: string) => dispatch({ type: "notice-raised", message }), []);
  const update = useUpdate(showNotice, reportError);

  const refreshWorkspaces = useCallback(() => fetchWorkspaces().then(dispatch).catch(reportError), [reportError]);

  useEffect(() => {
    const applyLive = (action: AppAction) => {
      liveUpdates.record(action);
      dispatch(action);
    };
    const unsubscribeStatus = window.agentFleet.onStatus((status) => applyLive({ type: "connection-changed", status }));
    const unsubscribeNotifications = window.agentFleet.onNotification((notification) => applyLive(toAction(notification)));
    applyAnswer(() => window.agentFleet.getStatus(), (status) => [{ type: "connection-changed", status }]).catch(reportError);
    return () => {
      unsubscribeStatus();
      unsubscribeNotifications();
    };
  }, [liveUpdates, applyAnswer, reportError]);

  const reloadSnapshot = useCallback(() => {
    applyAnswer(
      () => Promise.all([callDaemon("listProjects", {}), callDaemon("listRuns", {}), callDaemon("getDaemonInfo", {})]),
      ([projects, runs, daemonInfo]) => [{ type: "snapshot-loaded", projects, runs, daemonInfo }],
    ).catch(reportError);
    applyAnswer(() => callDaemon("listTasks", {}), (tasks) => [{ type: "tasks-loaded", tasks }]).catch(reportError);
    callDaemon("listAgents", {}).then(setAgentProfiles, reportError);
    applyReviews(() => callDaemon("listPullRequestReviews", {})).catch(reportError);
  }, [applyAnswer, applyReviews, reportError]);

  const setMaxConcurrentRuns = (count: number) =>
    runSafely(async () => {
      await callDaemon("setMaxConcurrentRuns", { count });
      reloadSnapshot();
    });

  useEffect(() => {
    if (state.connectionStatus !== "connected") return;
    const timer = setInterval(() => {
      callDaemon("getDaemonInfo", {})
        .then((daemonInfo) => dispatch({ type: "daemon-info-loaded", daemonInfo }))
        .catch(reportError);
    }, DAEMON_INFO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [state.connectionStatus, reportError]);

  const refreshAll = () => {
    reloadSnapshot();
    void refreshWorkspaces();
    setRefreshCount((count) => count + 1);
  };

  useEffect(() => {
    if (state.connectionStatus !== "connected") return;
    reloadSnapshot();
    void refreshWorkspaces();
  }, [state.connectionStatus, reloadSnapshot, refreshWorkspaces]);

  const { confirm, cancel: cancelConfirm, dialog: confirmDialog } = useConfirm();
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const runSafely = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      reportError(error);
    }
  };

  const addProject = (repoPath: string) =>
    runSafely(async () => dispatch({ type: "project-added", project: await callDaemon("addProject", { repoPath }) }));

  const createWorkspace = (name: string, rootPath: string) =>
    runSafely(async () => {
      const workspace = await callDaemon("createWorkspace", { name, rootPath });
      await refreshWorkspaces();
      dispatch({ type: "filter-changed", filter: { kind: "workspace", id: workspace.id } });
    });

  const addWorkspaceRepo = (workspaceId: string, projectId: string, role: string, hint: string) =>
    runSafely(async () => {
      await callDaemon("addWorkspaceRepo", { workspaceId, projectId, role, hint });
      await refreshWorkspaces();
    });

  const loadContext = useCallback(
    async (workspaceId: string): Promise<WorkspaceContext | null> => {
      try {
        return await callDaemon("getWorkspaceContext", { workspaceId });
      } catch (error) {
        reportError(error);
        return null;
      }
    },
    [reportError],
  );

  const saveContext = async (workspaceId: string, content: string): Promise<boolean> => {
    try {
      await callDaemon("saveWorkspaceContext", { workspaceId, content });
      await refreshWorkspaces();
      return true;
    } catch (error) {
      reportError(error);
      return false;
    }
  };

  const createRun = async (projectId: string, prompt: string): Promise<boolean> => {
    try {
      const run = await applyRun(() => callDaemon("createRun", { projectId, prompt }));
      closeNewRun();
      await selectRun(run.id);
      return true;
    } catch (error) {
      reportError(error);
      return false;
    }
  };

  const selectRun = (runId: string) =>
    runSafely(async () => {
      const { answer, updatesSinceRequest } = await liveUpdates.waitFor(() => callDaemon("getRunEvents", { runId }));
      const liveEvents = updatesSinceRequest.flatMap((update) => (update.type === "run-event-received" && update.runId === runId ? [update.event] : []));
      dispatch({ type: "run-selected", runId, events: appendUnseen(answer, liveEvents) });
    });

  const stopRun = (runId: string) => runSafely(() => applyRun(() => callDaemon("stopRun", { runId })));

  const createTask = async (draft: TaskDraft): Promise<boolean> => {
    try {
      const task = await applyTask(() => callDaemon("createTask", draft));
      dispatch({ type: "view-changed", view: "tasks" });
      dispatch({ type: "task-selected", taskId: task.id });
      closeNewTask();
      return true;
    } catch (error) {
      reportError(error);
      return false;
    }
  };

  const approveTask = (taskId: string) => runSafely(() => applyTask(() => callDaemon("approveTask", { taskId })));
  const rejectTask = (taskId: string) => runSafely(() => applyTask(() => callDaemon("rejectTask", { taskId })));
  const passTask = (taskId: string) =>
    runSafely(async () => {
      const isConfirmed = await confirm({
        title: "Pass → Done?",
        message: "The remaining steps are skipped and the pull request is opened with the work as it is. The pull request will say that you passed it.",
        items: [state.tasks.find((task) => task.id === taskId)?.title ?? taskId],
        confirmLabel: "Pass → Done",
        tone: "default",
      });
      if (!isConfirmed) return;
      await applyTask(() => callDaemon("passTask", { taskId }));
    });
  const markDoneElsewhere = async (taskId: string, reference: DoneElsewhereReference) => {
    await applyTask(() => callDaemon("closeTaskDoneElsewhere", { taskId, ...reference, closedBy: "app-user" }));
    dispatch({ type: "task-selected", taskId });
    closeDoneElsewhere();
  };
  const archiveTask = (taskId: string) =>
    runSafely(() => applyTasks(() => callDaemon("archiveTasks", { taskIds: [taskId] })));
  const unarchiveTask = (taskId: string) =>
    runSafely(() => applyTasks(() => callDaemon("unarchiveTasks", { taskIds: [taskId] })));
  const loadWorkerActivity = useCallback(async (id: string) => {
    try {
      return await callDaemon("listWorkerActivity", { id });
    } catch (error) {
      reportError(error);
      return [];
    }
  }, [reportError]);
  const openTaskMenu = (task: Task, event: MouseEvent) => {
    event.preventDefault();
    const items = buildTaskMenu(task, {
      open: (taskId) => dispatch({ type: "task-selected", taskId }),
      start: startTask,
      hold: holdTask,
      pass: passTask,
      markDoneElsewhere: setDoneElsewhereTaskId,
      archive: archiveTask,
      unarchive: unarchiveTask,
      openUrl: (url) => window.open(url, "_blank"),
      copy: (text) => void navigator.clipboard.writeText(text).catch(reportError),
      remove: deleteTask,
    });
    setMenu({ x: event.clientX, y: event.clientY, title: task.title, items });
  };
  const openTaskFile = (path: string) =>
    runSafely(async () => {
      const opened = await window.agentFleet.openTaskFile(path);
      if (!opened.ok) throw new Error(opened.error);
    });
  const confirmSetup = (targets: readonly SetupTarget[]) =>
    runSafely(async () => {
      if (targets.length === 0) return;
      const describeItem = (target: SetupTarget, item: string) => (targets.length > 1 ? `PR #${target.number}: ${personTodoText(item)}` : personTodoText(item));
      const isConfirmed = await confirm({
        title: "Is this setup done?",
        message: "Agent Fleet ticks these boxes in the pull request and notes that you confirmed them. The pull request still merges only when CI passes, the review is clear and there is no conflict.",
        items: [...new Set(targets.flatMap((target) => target.items.map((item) => describeItem(target, item))))],
        confirmLabel: "Yes, it is done",
        tone: "default",
      });
      if (!isConfirmed) return;
      for (const { url, items } of targets) await applyReviews(() => callDaemon("confirmPullRequestSetup", { url, items }));
    });
  const resubmitTask = (taskId: string) => runSafely(() => applyTask(() => callDaemon("resubmitTask", { taskId })));
  const moveTaskGroup = (group: readonly Task[], method: "startTasks" | "holdTasks", question: string) =>
    runSafely(async () => {
      if (group.length === 0) return;
      if (group.length > 1 && !(await confirm({ title: method === "startTasks" ? "Start together?" : "Hold together?", message: question, items: group.map((task) => task.title), confirmLabel: method === "startTasks" ? `Start ${group.length} tasks` : `Hold ${group.length} tasks`, tone: "default" }))) return;
      await applyTasks(() => callDaemon(method, { taskIds: group.map((task) => task.id) }));
    });
  const startTask = (taskId: string) =>
    moveTaskGroup(startGroupFor(state.tasks, taskId), "startTasks", "These tasks depend on each other, so they start together:");
  const holdTask = (taskId: string) =>
    moveTaskGroup(holdGroupFor(state.tasks, taskId), "holdTasks", "These queued tasks depend on it, so they go back on hold together:");
  const startFeature = (taskIds: string[]) =>
    runSafely(() => applyTasks(() => callDaemon("startTasks", { taskIds })));
  const holdFeature = (featureId: string) =>
    runSafely(() => applyTasks(() => callDaemon("holdTasks", { taskIds: [featureId] })));
  const deleteTask = (taskId: string) =>
    runSafely(async () => {
      const isConfirmed = await confirm({
        title: "Delete task?",
        message: "Its run logs, plan, review, proof and leftover worktrees are deleted. Its pull request and issue on GitHub are not touched.",
        items: [state.tasks.find((task) => task.id === taskId)?.title ?? taskId],
        confirmLabel: "Delete",
        tone: "danger",
      });
      if (!isConfirmed) return;
      await callDaemon("deleteTask", { taskId });
      dispatch({ type: "task-deselected" });
      reloadSnapshot();
    });
  const deleteTasks = (taskIds: readonly string[]) =>
    runSafely(async () => {
      const isConfirmed = await confirm({
        title: `Delete ${taskIds.length} task(s)?`,
        message: "Their run logs, plans, reviews, proofs and leftover worktrees are deleted. Pull requests and issues on GitHub are not touched.",
        items: taskIds.map((taskId) => state.tasks.find((task) => task.id === taskId)?.title ?? taskId),
        confirmLabel: "Delete",
        tone: "danger",
      });
      if (!isConfirmed) return;
      let remaining = [...taskIds];
      let refused = new Map<string, string>();
      for (let pass = 0; pass < taskIds.length && remaining.length > 0; pass++) {
        refused = new Map();
        for (const taskId of remaining) {
          await callDaemon("deleteTask", { taskId }).catch((error: unknown) => refused.set(taskId, error instanceof Error ? error.message : String(error)));
        }
        const isStuck = refused.size === remaining.length;
        remaining = [...refused.keys()];
        if (isStuck) break;
      }
      reloadSnapshot();
      if (refused.size > 0) dispatch({ type: "notice-raised", message: `Deleted ${taskIds.length - refused.size}; kept ${refused.size}: ${[...refused.values()].join(" · ")}` });
    });
  const answerTask = (taskId: string, note: string) =>
    runSafely(() => applyTask(() => callDaemon("answerTask", { taskId, note })));
  const editTask = (taskId: string, draft: TaskEdit) =>
    runSafely(() => applyTask(() => callDaemon("updateTask", { taskId, draft })));
  const reopenTask = (taskId: string, note: string) =>
    runSafely(() => applyTask(() => callDaemon("reopenTask", { taskId, note })));
  const requestTaskChanges = (taskId: string, note: string) =>
    runSafely(() => applyTask(() => callDaemon("requestTaskChanges", { taskId, note })));

  const loadTaskDocuments = useCallback(
    async (taskId: string): Promise<TaskDocuments | null> => {
      try {
        return await callDaemon("getTaskDocuments", { taskId });
      } catch (error) {
        reportError(error);
        return null;
      }
    },
    [reportError],
  );

  const requestTaskSummary = useCallback((taskId: string) => void callDaemon("summarizeTaskOnOpen", { taskId }).catch(reportError), [reportError]);

  const requestCardSummary = useCallback(
    async (taskId: string, note: TaskCardNote): Promise<boolean> => {
      try {
        await callDaemon("summarizeTaskCard", { taskId, note });
        return true;
      } catch (error) {
        reportError(error);
        return false;
      }
    },
    [reportError],
  );

  const loadDiff = async (runId: string): Promise<string> => {
    try {
      return (await callDaemon("getRunDiff", { runId })).diff;
    } catch (error) {
      reportError(error);
      return "";
    }
  };

  const mergeRun = (runId: string) =>
    runSafely(async () => {
      await applyRun(() => callDaemon("mergeRun", { runId }));
      dispatch({ type: "notice-raised", message: "Gathering started. The run card shows when it is gathered, being resolved, or needs you." });
    });

  const deleteWorktree = (runId: string) =>
    runSafely(async () => {
      if (!(await confirm({ title: "Delete worktree?", message: "Uncommitted changes in this run's worktree will be lost.", confirmLabel: "Delete", tone: "danger" }))) return;
      const firstAttempt = await callDaemon("deleteRunWorktree", { runId, isUnmergedBranchConfirmed: false });
      if (firstAttempt.outcome === "deleted") return;
      const confirmation = `Branch ${firstAttempt.branch} has commits that are not merged. Delete the branch and its commits anyway?`;
      if (!(await confirm({ title: "Delete unmerged branch?", message: confirmation, confirmLabel: "Delete branch", tone: "danger" }))) return;
      await callDaemon("deleteRunWorktree", { runId, isUnmergedBranchConfirmed: true });
    });

  const showWindowWithoutDialogs = () => {
    window.agentFleet.showWindow().catch(reportError);
    dispatch({ type: "task-deselected" });
    dispatch({ type: "run-deselected" });
    closeMenu();
    cancelConfirm();
    closeDoneElsewhere();
    update.closeDialog();
    setNewRunDialog(setAsideWhenOpen);
    setNewTaskDialog(setAsideWhenOpen);
  };

  const openAttentionItem = (item: AttentionItem) => {
    showWindowWithoutDialogs();
    dispatch({ type: "view-changed", view: item.taskId ? "tasks" : "prs" });
    if (item.taskId) {
      dispatch({ type: "task-selected", taskId: item.taskId });
      return;
    }
    const [url] = item.pullRequestUrls;
    setFocusedPullRequest(url ? { url } : null);
  };

  const allGroups = groupProjectsByWorkspace(state.workspaces, state.projects);
  const visibleGroups = applyBoardFilter(allGroups, state.filter);
  const visibleProjectIds = new Set(visibleGroups.flatMap((group) => group.members.map((member) => member.project.id)));
  const visibleRuns = state.runs.filter((run) => visibleProjectIds.has(run.projectId));
  const unassignedProjects = allGroups.find((group) => group.workspace === null)?.members.map((member) => member.project) ?? [];
  const runningEverywhere = state.runs.filter((run) => run.status === "running" && run.role !== "pr-review").length;
  const selectedRun = state.runs.find((run) => run.id === state.selectedRunId);
  const activeAgents = listActiveAgents(state.runs, agentProfiles, state.projects, state.tasks, state.daemonInfo);
  const editingWorkspace = state.workspaces.find((workspace) => workspace.id === state.editingContextWorkspaceId);
  const preferredProjectId = visibleGroups.length === 1 && visibleGroups[0]?.members.length === 1 ? (visibleGroups[0].members[0]?.project.id ?? null) : null;
  const title = describeBoardTitle(state.filter, visibleGroups);
  const doneElsewhereTask = state.tasks.find((task) => task.id === doneElsewhereTaskId);
  const selectedTask = state.tasks.find((task) => task.id === state.selectedTaskId);
  const visibleTasks = state.tasks.filter((task) => visibleProjectIds.has(task.homeProjectId));
  const featureFilter: FeatureFilter =
    featureFilterValue === STANDALONE_TASKS
      ? { kind: "standalone" }
      : visibleTasks.some((task) => task.id === featureFilterValue && task.integrationBranch)
        ? { kind: "feature", id: featureFilterValue }
        : { kind: "all" };
  const filteredTasks = filterByTime(filterByFeature(visibleTasks, featureFilter), state.runs, timeRange, now, customRange);
  const prReviewer = state.daemonInfo?.workers.find((worker) => worker.id === PR_REVIEWER_ID) ?? null;
  const pullRequestData = state.daemonInfo && state.areReviewsLoaded ? collectPullRequestData(state.tasks, state.pullRequestReviews, prReviewer) : undefined;
  const board: BoardContext = { tasksById: new Map(state.tasks.map((task) => [task.id, task])), now, rescuerActs: doesRescuerAct(state.daemonInfo), pullRequests: pullRequestData };
  const attentionItems = attentionItemsOf(state.tasks, board);
  const isAttentionKnown = state.areTasksLoaded && pullRequestData !== undefined;
  const openBoardFor = (items: readonly AttentionItem[]) => {
    showWindowWithoutDialogs();
    chooseView("tasks");
    setTaskLayout("board");
    const isHidden = (taskId: string | null) => state.tasks.some((task) => task.id === taskId) && !filteredTasks.some((task) => task.id === taskId);
    if (!items.some((item) => isHidden(item.taskId))) return;
    dispatch({ type: "filter-changed", filter: { kind: "all" } });
    setFeatureFilterValue(ALL_FEATURES);
    setTimeRange("all");
  };
  useAttention({ items: attentionItems, settlingKeys: settlingKeysOf(state.tasks, board), isKnown: isAttentionKnown, areNotificationsOn, openItem: openAttentionItem, openBoard: openBoardFor, reportError });
  const stoppedTasks = filteredTasks.filter((task) => task.stage === "failed" && !task.integrationBranch).length;
  const hasDaemonAnswered = state.daemonInfo !== null;
  const panelKey = `${refreshCount}-${hasDaemonAnswered}`;
  const reportPanelError = hasDaemonAnswered ? reportError : ignoreUntilConnected;
  const hasDrawer = Boolean(selectedRun || editingWorkspace || selectedTask);

  return (
    <div className="app" style={{ "--rail-width": `${railWidth}px` } as CSSProperties}>
      <RailResizer width={railWidth} onResize={setRailWidth} />
      <WorkspaceRail
        groups={allGroups}
        runs={state.runs}
        filter={state.filter}
        onFilterChange={(filter) => dispatch({ type: "filter-changed", filter })}
        onAddProject={addProject}
        onCreateWorkspace={createWorkspace}
        activeAgents={activeAgents}
        now={now}
        onSelectRun={selectRun}
      />
      <section className="main">
        <header className="top">
          <h1>{title}</h1>
          <StatsBar runs={visibleRuns} stoppedTasks={stoppedTasks} runningEverywhere={runningEverywhere} maxConcurrentRuns={state.daemonInfo?.maxConcurrentRuns ?? null} />
          {isAttentionKnown && (
            <button type="button" className={attentionItems.length > 0 ? "needs-you-count active" : "needs-you-count"} data-testid="needs-you-count" onClick={() => chooseView(attentionItems.length > 0 && attentionItems.every((item) => item.taskId === null) ? "prs" : "tasks")}>
              <b>{attentionItems.length}</b> {attentionItems.length === 1 ? "thing needs you" : "things need you"}
            </button>
          )}
          <span className={`connection connection-${state.connectionStatus}`} data-testid="connection-status">
            daemon {state.connectionStatus}
          </span>
          {state.connectionStatus === "disconnected" && (
            <button type="button" onClick={() => window.agentFleet.reconnect().catch(reportError)}>
              Reconnect
            </button>
          )}
          {update.status && <UpdateButton status={update.status} onOpen={update.openDialog} />}
          <NotificationSwitch areOn={areNotificationsOn} onChange={changeNotifications} />
          <ThemeSelect />
        </header>
        <div className="toolbar">
          <div className="tabs" role="tablist">
            {VIEWS.map(([view, label]) => (
              <button
                key={view}
                type="button"
                role="tab"
                data-testid={`tab-${view}`}
                aria-selected={state.view === view}
                className={state.view === view ? "on" : undefined}
                onClick={() => chooseView(view)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="toolbar-actions">
            <button type="button" className="ghost" data-testid="refresh-button" title="Reload everything from the daemon, keeping this tab" disabled={state.connectionStatus !== "connected"} onClick={refreshAll}>
              ↻ Refresh
            </button>
            <button type="button" data-testid="open-new-run" disabled={state.projects.length === 0} onClick={() => setNewRunDialog("open")}>
              + Quick run
            </button>
            <button type="button" className="primary" data-testid="open-new-task" disabled={state.projects.length === 0} onClick={() => setNewTaskDialog("open")}>
              + New task
            </button>
          </div>
        </div>
        {newRunDialog !== "closed" && (
          <Modal title="Quick run (one agent, no plan)" isSetAside={newRunDialog === "set-aside"} onClose={closeNewRun}>
            <NewRunForm projects={state.projects} preferredProjectId={preferredProjectId} onCreateRun={createRun} />
          </Modal>
        )}
        {newTaskDialog !== "closed" && (
          <Modal title="New task for the agent team" isSetAside={newTaskDialog === "set-aside"} onClose={closeNewTask}>
            <NewTaskForm projects={state.projects} tasks={state.tasks} preferredProjectId={preferredProjectId} onCreateTask={createTask} onError={reportError} />
          </Modal>
        )}
        {state.noticeMessage && (
          <div className="notice-banner" role="status" data-testid="notice-banner">
            <span>{state.noticeMessage}</span>
            <button type="button" onClick={() => dispatch({ type: "notice-dismissed" })}>
              Dismiss
            </button>
          </div>
        )}
        <SkillsFailureNotice report={state.daemonInfo?.skills} />
        {state.errorMessage && (
          <div className="error-banner" role="alert" data-testid="error-banner">
            <span>{state.errorMessage}</span>
            <button type="button" onClick={() => dispatch({ type: "error-dismissed" })}>
              Dismiss
            </button>
          </div>
        )}
        <div className={hasDrawer ? "body with-drawer" : "body"}>
          <div className="board">
            {state.view === "fleet" ? (
              <>
                <AttentionList runs={selectAttentionRuns(visibleRuns, now)} projects={state.projects} onSelectRun={selectRun} />
                <WorkspaceBoard
                  groups={visibleGroups}
                  unassignedProjects={unassignedProjects}
                  contextStatus={state.contextStatus}
                  runs={visibleRuns}
                  tasks={state.tasks}
                  agents={agentProfiles}
                  selectedRunId={state.selectedRunId}
                  now={now}
                  onSelectRun={selectRun}
                  onEditContext={(workspaceId) => dispatch({ type: "context-editor-opened", workspaceId })}
                  onAddRepo={addWorkspaceRepo}
                />
              </>
            ) : state.view === "tasks" ? (
              <>
                <ActivityPanel
                  key={panelKey}
                  agents={activeAgents}
                  pausedUntil={state.daemonInfo?.pausedUntil ?? null}
                  maxConcurrentRuns={state.daemonInfo?.maxConcurrentRuns ?? null}
                  now={now}
                  onSelectRun={selectRun}
                  onResumeNow={() =>
                    callDaemon("resumeAfterUsageLimit", {})
                      .then((daemonInfo) => dispatch({ type: "daemon-info-loaded", daemonInfo }))
                      .catch(reportError)
                  }
                  onError={reportPanelError}
                />
                <div className="task-view-tools">
                <div className="layout-switch" role="tablist">
                  {(["board", "list"] as const).map((layout) => (
                    <button key={layout} type="button" role="tab" data-testid={`task-layout-${layout}`} aria-selected={taskLayout === layout} className={taskLayout === layout ? "on" : undefined} onClick={() => chooseTaskLayout(layout)}>
                      {layout === "board" ? "Board" : "List"}
                    </button>
                  ))}
                </div>
                <select className="feature-filter" data-testid="feature-filter" aria-label="Show tasks of" value={featureFilterValue} onChange={(event) => setFeatureFilterValue(event.target.value)}>
                  <option value={ALL_FEATURES}>All tasks</option>
                  <option value={STANDALONE_TASKS}>Standalone tasks</option>
                  {listFeatures(visibleTasks).map((feature) => (
                    <option key={feature.id} value={feature.id}>
                      Feature: {feature.title}
                    </option>
                  ))}
                </select>
                <select className="feature-filter" data-testid="time-filter" aria-label="Show tasks active" value={timeRange} onChange={(event) => setTimeRange(event.target.value as TimeRange)}>
                  {(Object.keys(TIME_RANGE_LABELS) as TimeRange[]).map((range) => (
                    <option key={range} value={range}>
                      {TIME_RANGE_LABELS[range]}
                    </option>
                  ))}
                </select>
                {timeRange === "custom" && (
                  <span className="date-range" data-testid="date-range">
                    <input type="date" aria-label="From" value={customRange.from} max={customRange.to} onChange={(event) => setCustomRange({ ...customRange, from: event.target.value })} />
                    <span className="muted">→</span>
                    <input type="date" aria-label="To" value={customRange.to} min={customRange.from} onChange={(event) => setCustomRange({ ...customRange, to: event.target.value })} />
                  </span>
                )}
                </div>
                {taskLayout === "board" && (
                  <FeatureStrip
                    features={splitArchived(listFeatures(filteredTasks), state.tasks, now).active.filter((feature) => feature.stage !== "done" && feature.stage !== "not-needed")}
                    tasks={state.tasks}
                    onOpen={(taskId) => dispatch({ type: "task-selected", taskId })}
                    onStart={startFeature}
                    onHold={holdFeature}
                    onPass={passTask}
                    onContextMenu={openTaskMenu}
                  />
                )}
                {filteredTasks.length === 0 && visibleTasks.length > 0 ? (
                  <p className="muted empty" data-testid="feature-filter-empty">
                    No tasks match this filter.
                  </p>
                ) : taskLayout === "list" ? (
                  <TaskList
                    tasks={filteredTasks}
                    board={board}
                    projects={state.projects}
                    activeAgentsByTask={groupByTask(activeAgents)}
                    onSelectTask={(taskId) => dispatch({ type: "task-selected", taskId })}
                    onDeleteTasks={deleteTasks}
                    onTaskContextMenu={openTaskMenu}
                  />
                ) : (
                <TasksView
                  activeAgentsByTask={groupByTask(activeAgents)}
                  tasks={filteredTasks}
                  board={board}
                  isConnected={state.connectionStatus === "connected"}
                  projects={state.projects}
                  selectedTaskId={state.selectedTaskId}
                  onSelectTask={(taskId) => dispatch({ type: "task-selected", taskId })}
                  onStartTask={startTask}
                  onHoldTask={holdTask}
                  onConfirmSetup={confirmSetup}
                  onTaskContextMenu={openTaskMenu}
                  onSummarizeCard={requestCardSummary}
                />
                )}
              </>
            ) : state.view === "prs" ? (
              <PullRequestsView
                tasks={state.tasks}
                projects={state.projects}
                reviews={state.pullRequestReviews}
                worker={prReviewer}
                data={pullRequestData}
                rescuerActs={board.rescuerActs}
                focus={focusedPullRequest}
                onConfirmSetup={confirmSetup}
                now={now}
                onOpenTask={(taskId) => dispatch({ type: "task-selected", taskId })}
                onReviewAgain={(id) => runSafely(() => applyReviews(() => callDaemon("reviewPullRequestsNow", { id })))}
                onCheckNow={() => runSafely(() => applyReviews(() => callDaemon("reviewPullRequestsNow", {})))}
              />
            ) : state.view === "workers" ? (
              <WorkersView
                workers={state.daemonInfo?.workers ?? []}
                projects={state.projects}
                agents={agentProfiles}
                now={now}
                maxSlots={state.daemonInfo?.maxConcurrentRuns ?? 1}
                onLoadActivity={loadWorkerActivity}
                onSave={async (settings) => {
                  try {
                    const previous = state.daemonInfo?.workers.find((worker) => worker.id === settings.id);
                    const alreadyMerging = new Set(previous?.mode === "merge" && previous.isEnabled ? previous.projectIds : []);
                    const newlyMerging = settings.mode === "merge" && settings.isEnabled ? settings.projectIds.filter((projectId) => !alreadyMerging.has(projectId)) : [];
                    if (newlyMerging.length > 0) {
                      const isConfirmed = await confirm({
                        title: "Turn on auto-merge?",
                        message: "The PR Reviewer Worker will squash-merge your pull requests in these repositories without asking, once its review is clear and CI passed or did not run. Pull requests touching deploy/, CI config, migrations, contracts, auth or payments still wait for you.",
                        items: newlyMerging.map((projectId) => state.projects.find((project) => project.id === projectId)?.repoPath.split(/[\\/]/).pop() ?? projectId),
                        confirmLabel: "Allow auto-merge",
                        tone: "danger",
                      });
                      if (!isConfirmed) return;
                    }
                    await callDaemon("saveWorkerSettings", settings);
                    dispatch({ type: "daemon-info-loaded", daemonInfo: await callDaemon("getDaemonInfo", {}) });
                  } catch (error) {
                    reportError(error);
                  }
                }}
                onRunNow={async (workerId) => {
                  try {
                    if (workerId === PR_REVIEWER_ID) await applyReviews(() => callDaemon("reviewPullRequestsNow", {}));
                    else await callDaemon("runWorkerNow", { id: workerId });
                    dispatch({ type: "daemon-info-loaded", daemonInfo: await callDaemon("getDaemonInfo", {}) });
                  } catch (error) {
                    reportError(error);
                  }
                }}
              />
            ) : state.view === "workflows" ? (
              <TeamView key={panelKey} onError={reportPanelError} section="workflows" />
            ) : (
              <>
                <AgentsView
                  daemonInfo={state.daemonInfo}
                  onSetMaxConcurrentRuns={setMaxConcurrentRuns}
                  currentVersion={update.status?.currentVersion ?? null}
                  isCheckingForUpdates={update.isChecking}
                  onCheckForUpdates={update.checkNow}
                  onRestartDaemon={() => {
                    if (!window.confirm("Khởi động lại daemon? Agent đang chạy sẽ dừng, rồi task chạy tiếp từ đúng bước khi daemon lên lại.")) return;
                    window.agentFleet
                      .restartDaemon()
                      .then((result) => {
                        if (!result.ok) reportError(new Error(result.error));
                      })
                      .catch(reportError);
                  }}
                />
                <SkillUpdatesNotice report={state.daemonInfo?.skills} />
                <TeamView key={`agents-${panelKey}`} onError={reportPanelError} section="agents" />
                <StoragePanel key={panelKey} onError={reportPanelError} onCleared={reloadSnapshot} />
              </>
            )}
          </div>
          {selectedTask && (
            <TaskDetail
              key={selectedTask.id}
              task={selectedTask}
              tasks={state.tasks}
              projects={state.projects}
              runs={state.runs}
              board={board}
              onSummaryMissing={requestTaskSummary}
              onSelectTask={(taskId) => dispatch({ type: "task-selected", taskId })}
              onLoadDocuments={loadTaskDocuments}
              onApprove={approveTask}
              onReject={rejectTask}
              onResubmit={resubmitTask}
              onStart={startTask}
              onPass={passTask}
              onMarkDoneElsewhere={setDoneElsewhereTaskId}
              onHold={holdTask}
              onDelete={deleteTask}
              onRequestChanges={requestTaskChanges}
              onReopen={reopenTask}
              onAnswer={answerTask}
              onSelectRun={selectRun}
              onOpenFile={openTaskFile}
              onArchive={archiveTask}
              onUnarchive={unarchiveTask}
              onEdit={editTask}
              onConfirmSetup={confirmSetup}
              onClose={doneElsewhereTask ? keepOpen : () => dispatch({ type: "task-deselected" })}
            />
          )}
          {doneElsewhereTask && (
            <Modal title={doneElsewhereLabelOf(doneElsewhereTask) ?? DONE_ELSEWHERE_LABEL} onClose={closeDoneElsewhere}>
              <DoneElsewhereForm key={doneElsewhereTask.id} task={doneElsewhereTask} onSubmit={(reference) => markDoneElsewhere(doneElsewhereTask.id, reference)} />
            </Modal>
          )}
          {editingWorkspace && (
            <ContextEditor
              workspace={editingWorkspace}
              onLoad={loadContext}
              onSave={saveContext}
              onClose={() => dispatch({ type: "context-editor-closed" })}
            />
          )}
          {selectedRun && (
            <RunDetail
              run={selectedRun}
              project={state.projects.find((project) => project.id === selectedRun.projectId)}
              events={state.selectedRunEvents}
              now={now}
              onStopRun={stopRun}
              onLoadDiff={loadDiff}
              onDeleteWorktree={deleteWorktree}
              onMergeRun={mergeRun}
              onClose={() => dispatch({ type: "run-deselected" })}
            />
          )}
        </div>
      </section>
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
      {update.isDialogOpen && update.status?.latest && <UpdateDialog status={update.status} latest={update.status.latest} onClose={update.closeDialog} />}
      {confirmDialog}
    </div>
  );
}
