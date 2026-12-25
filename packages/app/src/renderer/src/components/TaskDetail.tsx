import { useEffect, useState } from "react";
import type { Project, Run, Task, TaskDocuments } from "@agent-fleet/shared";
import { withoutFileNames } from "@agent-fleet/shared";
import { pullRequestsOf, type BoardContext } from "../board-groups";
import type { SetupTarget } from "../board-pull-requests";
import type { TaskEdit } from "../task-edit";
import { currentActivityOf, endReasonOf, personActionOf, shortNameWithoutFiles, summaryTextOf } from "../task-detail-model";
import { unfinishedDependenciesOf } from "../task-status-line";
import { CriteriaList } from "./task-detail/CriteriaList";
import { DetailSection } from "./task-detail/DetailSection";
import { FeatureLinks } from "./task-detail/FeatureLinks";
import { FullBrief } from "./task-detail/FullBrief";
import { NeedsYou } from "./task-detail/NeedsYou";
import { OpenQuestions } from "./task-detail/OpenQuestions";
import { RescueRecord } from "./task-detail/RescueRecord";
import { TaskActions } from "./task-detail/TaskActions";
import { TaskHeader } from "./task-detail/TaskHeader";
import { TaskProgress } from "./task-detail/TaskProgress";
import { Agents, Decisions, Landings } from "./task-detail/TaskRecords";
import { TaskSummary } from "./task-detail/TaskSummary";
import { TechnicalDetails } from "./task-detail/TechnicalDetails";
import { TaskDocumentTabs } from "./TaskDocumentTabs";

interface TaskDetailProps {
  task: Task;
  tasks: readonly Task[];
  projects: readonly Project[];
  runs: readonly Run[];
  board: BoardContext;
  onSummaryMissing: (taskId: string) => void;
  onSelectTask: (taskId: string) => void;
  onLoadDocuments: (taskId: string) => Promise<TaskDocuments | null>;
  onApprove: (taskId: string) => Promise<void>;
  onReject: (taskId: string) => Promise<void>;
  onResubmit: (taskId: string) => Promise<void>;
  onStart: (taskId: string) => Promise<void>;
  onPass: (taskId: string) => Promise<void>;
  onMarkDoneElsewhere: (taskId: string) => void;
  onHold: (taskId: string) => Promise<void>;
  onDelete: (taskId: string) => Promise<void>;
  onRequestChanges: (taskId: string, note: string) => Promise<void>;
  onReopen: (taskId: string, note: string) => Promise<void>;
  onAnswer: (taskId: string, note: string) => Promise<void>;
  onSelectRun: (runId: string) => void;
  onOpenFile: (path: string) => void;
  onArchive: (taskId: string) => Promise<void>;
  onUnarchive: (taskId: string) => Promise<void>;
  onEdit: (taskId: string, draft: TaskEdit) => Promise<void>;
  onConfirmSetup: (targets: readonly SetupTarget[]) => void;
  onClose: () => void;
}

function documentCountOf({ images: _images, verification: _verification, ...tabs }: TaskDocuments): number {
  return Object.values(tabs).filter(Boolean).length;
}

export function TaskDetail(props: TaskDetailProps) {
  const { task, tasks, projects, runs, board, onSummaryMissing, onSelectTask, onLoadDocuments, onApprove, onReject, onResubmit, onStart, onPass, onMarkDoneElsewhere, onHold, onDelete, onRequestChanges, onReopen, onAnswer, onSelectRun, onOpenFile, onArchive, onUnarchive, onEdit, onConfirmSetup, onClose } = props;
  const [documents, setDocuments] = useState<TaskDocuments | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [wasOpenedWithoutSummary] = useState(() => task.description.trim() !== "" && summaryTextOf(task) === null);
  const projectName = (projectId: string) => projects.find((project) => project.id === projectId)?.name ?? "unknown";
  const taskRuns = runs.filter((run) => run.taskId === task.id).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const waitsFor = unfinishedDependenciesOf(task, board.tasksById).map((dependency) => shortNameWithoutFiles(dependency.title));
  const personAction = personActionOf(task, board);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  useEffect(() => {
    if (wasOpenedWithoutSummary) onSummaryMissing(task.id);
  }, [task.id, wasOpenedWithoutSummary, onSummaryMissing]);

  useEffect(() => {
    let isCurrent = true;
    onLoadDocuments(task.id).then((loaded) => {
      if (isCurrent) setDocuments(loaded);
    });
    return () => {
      isCurrent = false;
    };
  }, [task.id, task.stage, task.planPath, task.reviewPath, task.failureReason, onLoadDocuments]);

  const act = async (action: () => Promise<void>) => {
    setIsBusy(true);
    await action();
    setIsBusy(false);
  };
  const stageControls = { task, isBusy, act, onApprove, onReject, onRequestChanges, onResubmit, onStart, onAnswer, onPass, onEdit };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal task-modal task-detail" role="dialog" aria-modal="true" aria-label={withoutFileNames(task.title)} data-testid="task-detail" data-task-id={task.id}>
        <TaskHeader task={task} repositoryName={projectName(task.homeProjectId)} endReason={endReasonOf(task, board)} onClose={onClose} />
        <div className="task-modal-body">
          <TaskSummary task={task} />
          {personAction !== null && <NeedsYou action={personAction} pullRequests={pullRequestsOf(task, board).filter(({ standing }) => standing.kind !== "waiting")} onConfirmSetup={onConfirmSetup} {...stageControls} />}
          <RescueRecord task={task} />
          <TaskProgress task={task} activity={currentActivityOf(task, board, waitsFor)} projectName={projectName} />
          <CriteriaList task={task} review={documents?.review?.content ?? null} images={documents?.images ?? {}} />
          <FullBrief description={task.description} />
          <TaskActions {...stageControls} areStageControlsElsewhere={personAction !== null} onReopen={onReopen} onHold={onHold} onArchive={onArchive} onUnarchive={onUnarchive} onMarkDoneElsewhere={onMarkDoneElsewhere} onDelete={onDelete} />
          {personAction === null && <OpenQuestions task={task} />}
          {task.source && (
            <p className="muted" data-testid="task-issue">
              From GitHub issue{" "}
              <a href={task.source.url} target="_blank" rel="noreferrer">
                #{task.source.number}
              </a>
            </p>
          )}
          <FeatureLinks task={task} tasks={tasks} onSelectTask={onSelectTask} />
          <Decisions decisions={task.decisions} />
          <TechnicalDetails task={task} tasks={tasks} projectName={projectName} />
          <Agents runs={taskRuns} projectName={projectName} onSelectRun={onSelectRun} />
          <Landings landings={task.landings} projectName={projectName} />
          {documents && (
            <DetailSection title="Documents" count={documentCountOf(documents)} testId="task-documents-section">
              <TaskDocumentTabs task={task} documents={documents} onOpenFile={onOpenFile} />
            </DetailSection>
          )}
        </div>
      </div>
    </div>
  );
}
