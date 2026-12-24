import { setupTargetsOf, type OpenPullRequest, type SetupTarget } from "../../board-pull-requests";
import { SetupTodos } from "../SetupTodos";
import { OpenQuestions } from "./OpenQuestions";
import { FullTextWhenShortened, PlainText } from "./PlainText";
import { StageControls, type StageControlsProps } from "./StageControls";

interface NeedsYouProps extends StageControlsProps {
  action: string;
  pullRequests: readonly OpenPullRequest[];
  onConfirmSetup: (targets: readonly SetupTarget[]) => void;
}

export function NeedsYou({ action, pullRequests, onConfirmSetup, ...controls }: NeedsYouProps) {
  const setupTargets = setupTargetsOf(pullRequests);
  const isListedAsSetup = setupTargets.length > 0 && pullRequests.some(({ standing }) => standing.kind === "setup" && standing.action === action);
  return (
    <section className="detail-block needs-you" data-testid="task-needs-you">
      <h3>Needs you</h3>
      {!isListedAsSetup && (
        <>
          <p className="needs-you-action" data-testid="needs-person">
            <PlainText text={action} />
          </p>
          <FullTextWhenShortened text={action} />
        </>
      )}
      {setupTargets.map((target) => (
        <SetupTodos key={target.url} target={target} onConfirm={onConfirmSetup} />
      ))}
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
