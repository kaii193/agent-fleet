import { withoutFileNames, withShortFileNames } from "@agent-fleet/shared";
import { InlineMarkdown } from "../Markdown";

export function PlainText({ text }: { text: string }) {
  return <InlineMarkdown text={withoutFileNames(text)} />;
}

export function TextWithShortFileNames({ text }: { text: string }) {
  return <InlineMarkdown text={withShortFileNames(text)} />;
}

export function FullTextWhenShortened({ text }: { text: string }) {
  if (withoutFileNames(text) === text) return null;
  return (
    <details className="full-text">
      <summary>Full text with file names</summary>
      <p>
        <InlineMarkdown text={text} />
      </p>
    </details>
  );
}
