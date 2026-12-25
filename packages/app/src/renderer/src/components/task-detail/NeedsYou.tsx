import { Fragment } from "react";
import { actionLinesOf, setupTargetsOf, type OpenPullRequest, type SetupTarget } from "../../board-pull-requests";
import { handoverGapsShownOf } from "@agent-fleet/shared";
import { changedFilesOf } from "../../changed-files";
import { SetupTodos } from "../SetupTodos";
import { OpenQuestions } from "./OpenQuestions";
import { ChangedFiles } from "./ChangedFiles";
import { FullTextWhenShortened, TextWithShortFileNames } from "./PlainText";
import { StageControls, type StageControlsProps } from "./StageControls";

interface NeedsYouProps extends StageControlsProps {
  action: string;
  pullRequests: readonly OpenPullRequest[];
  onConfirmSetup: (targets: readonly SetupTarget[]) => void;
}

function NoFixReason({ reason }: { reason: string | undefined }) {
  if (!reason) return null;
  return (
    <>
      <p className="needs-you-action" data-testid="no-fix-reason">
        <TextWithShortFileNames text={reason} />
      </p>
      <FullTextWhenShortened text={reason} />
    </>
  );
}

export function NeedsYou({ action, pullRequests, onConfirmSetup, ...controls }: NeedsYouProps) {
  const gapItems = [...new Set(handoverGapsShownOf(controls.task).flatMap((gap) => gap.items))];
  const setupTargets = setupTargetsOf(pullRequests);
  const standing = pullRequests.find((pullRequest) => pullRequest.standing.action === action)?.standing;
  const actionLines = standing ? actionLinesOf(standing) : [action];
  const isListedAsSetup = setupTargets.length > 0 && standing?.kind === "setup";
  return (
    <section className="detail-block needs-you" data-testid="task-needs-you">
      <h3>Needs you</h3>
      {!isListedAsSetup && (
        <div className="needs-you-lines" data-testid="needs-person">
          {actionLines.map((line, index) => (
            <Fragment key={index}>
              <p className="needs-you-action" data-testid="needs-person-line">
                <TextWithShortFileNames text={line} />
              </p>
              <FullTextWhenShortened text={line} />
            </Fragment>
          ))}
        </div>
      )}
      {gapItems.length > 0 && (
        <ul className="gap-items" data-testid="handover-gap-items">
          {gapItems.map((item) => (
            <li key={item}>
              <TextWithShortFileNames text={item} />
            </li>
          ))}
        </ul>
      )}
      {setupTargets.map((target) => (
        <Fragment key={target.url}>
          {isListedAsSetup && <NoFixReason reason={pullRequests.find(({ url }) => url === target.url)?.standing.noFixReason} />}
          <SetupTodos target={target} onConfirm={onConfirmSetup} />
        </Fragment>
      ))}
      <ChangedFiles files={changedFilesOf(controls.task, pullRequests)} />
      {pullRequests.map(({ url, number }) => (
        <p key={url}>
          <a href={url} target="_blank" rel="noreferrer" data-testid="needs-you-pull-request">
            Open PR #{number} ↗
          </a>
        </p>
      ))}
      <OpenQuestions task={controls.task} />
      <StageControls {...controls} />
    </section>
  );
}
