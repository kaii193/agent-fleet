import { OpenQuestions } from "./OpenQuestions";
import { FullTextWhenShortened, PlainText } from "./PlainText";
import { StageControls, type StageControlsProps } from "./StageControls";

export function NeedsYou({ action, ...controls }: StageControlsProps & { action: string }) {
  return (
    <section className="detail-block needs-you" data-testid="task-needs-you">
      <h3>Needs you</h3>
      <p className="needs-you-action" data-testid="needs-person">
        <PlainText text={action} />
      </p>
      <FullTextWhenShortened text={action} />
      <OpenQuestions task={controls.task} />
      <StageControls {...controls} />
    </section>
  );
}
