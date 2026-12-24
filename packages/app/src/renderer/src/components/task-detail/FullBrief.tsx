import { withLabelHeadings } from "../../task-detail-model";
import { Markdown } from "../Markdown";
import { DetailSection } from "./DetailSection";

export function FullBrief({ description }: { description: string }) {
  if (!description.trim()) return null;
  return (
    <DetailSection title="Full brief for the agents" testId="task-brief">
      <Markdown text={withLabelHeadings(description)} testId="task-description" />
    </DetailSection>
  );
}
