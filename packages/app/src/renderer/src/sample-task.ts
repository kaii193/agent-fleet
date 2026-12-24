import type { Task, TaskClosure, TaskRescueGiveUp } from "@agent-fleet/shared";

export const SAMPLE_NOW = new Date("2026-12-24T12:00:00.000Z");
const SAMPLE_TIME = "2026-12-24T11:00:00.000Z";

export function makeTask(overrides: Partial<Task>): Task {
  return {
    id: "t1",
    homeProjectId: "p1",
    title: "Sample task",
    description: "",
    stage: "backlog",
    workflowName: "",
    steps: [],
    stepIndex: 0,
    reviewVerdict: null,
    goal: null,
    source: null,
    priority: "P2",
    risk: null,
    dependsOn: [],
    waitForMerge: false,
    stack: null,
    dependencyWait: null,
    parentId: null,
    integrationBranch: null,
    diagnosisCount: 0,
    diagnosisNote: null,
    failureSummary: null,
    descriptionSummary: null,
    reviewSummary: null,
    passedSteps: [],
    archivedAt: null,
    isUnclear: false,
    failureKind: null,
    recovery: null,
    mode: { kind: "auto" },
    checkRunId: null,
    readinessNote: null,
    reviewRound: 0,
    fixRunIds: [],
    commitTitle: null,
    landings: [],
    targetBranch: null,
    planRunIds: [],
    planPath: null,
    repoOrder: [],
    devRunIds: [],
    reviewRunId: null,
    reviewPath: null,
    devStepIndex: 0,
    revisionNote: null,
    reopenNote: null,
    needsPerson: null,
    criteria: [],
    personTodos: [],
    isStoppedByPerson: false,
    decisions: [],
    acceptance: [],
    verification: null,
    failureReason: null,
    isRetryable: false,
    retryCount: 0,
    isChecked: false,
    isHeld: false,
    spent: { rounds: 0, runs: 0, costUsd: 0, activeMs: 0, granted: 0 },
    budget: null,
    ledger: [],
    diagnosesUsed: 0,
    ladderStep: 0,
    stopKind: null,
    questions: [],
    claims: [],
    roundNote: null,
    todayCheck: null,
    pendingSnapshots: {},
    installedWorktrees: [],
    createdAt: SAMPLE_TIME,
    updatedAt: SAMPLE_TIME,
    ...overrides,
  };
}

export function makeClosure(overrides: Partial<TaskClosure>): TaskClosure {
  return { kind: "done-elsewhere", closedBy: "app-user", reference: { kind: "pull-request", url: "https://example.invalid/pull/7" }, at: SAMPLE_TIME, ...overrides };
}

export function makeLanding(state: Task["landings"][number]["state"]): Task["landings"][number] {
  return { projectId: "p1", branch: "feat/sample", prUrl: "https://example.invalid/pull/1", autoMerge: false, state, note: null };
}

export function makeRescueGiveUp(overrides: Partial<TaskRescueGiveUp> = {}): TaskRescueGiveUp {
  return { code: "left", rootCause: "Hai quy tắc trái nhau.", why: "Worker đã xem lại và để nguyên task.", needed: "Chọn một quy tắc.", rescues: 0, at: SAMPLE_TIME, ...overrides };
}
