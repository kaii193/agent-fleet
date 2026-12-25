import type { ReactNode } from "react";

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: Array<{ depth: number; marker: string | null; text: string }> }
  | { kind: "code"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "table"; rows: string[][] }
  | { kind: "rule" };

const HEADING = /^(#{1,6})\s+(.*)$/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}/;
const RULE = /^\s*(---|\*\*\*|___)\s*$/;
const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|!\[[^\]]*\]\([^)\s]+\)|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*\*)/g;
const LINK = /^\[([^\]]+)\]\(([^)\s]+)\)$/;
const IMAGE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;

type Images = Readonly<Record<string, string>>;
const SPACES_PER_LEVEL = 2;

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flushParagraph = () => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
    paragraph = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim().startsWith("```")) {
      flushParagraph();
      const code: string[] = [];
      for (index++; index < lines.length && !(lines[index] ?? "").trim().startsWith("```"); index++) code.push(lines[index] ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({ kind: "heading", level: heading[1]?.length ?? 1, text: heading[2] ?? "" });
      continue;
    }
    if (RULE.test(line)) {
      flushParagraph();
      blocks.push({ kind: "rule" });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      flushParagraph();
      const entry = { depth: Math.floor((item[1]?.length ?? 0) / SPACES_PER_LEVEL), marker: /\d/.test(item[2] ?? "") ? (item[2] ?? null) : null, text: item[3] ?? "" };
      const previous = blocks.at(-1);
      if (previous?.kind === "list") previous.items.push(entry);
      else blocks.push({ kind: "list", items: [entry] });
      continue;
    }
    if (TABLE_ROW.test(line)) {
      flushParagraph();
      if (TABLE_DIVIDER.test(line) && !/[a-zA-Z0-9]/.test(line)) continue;
      const previous = blocks.at(-1);
      if (previous?.kind === "table") previous.rows.push(splitRow(line));
      else blocks.push({ kind: "table", rows: [splitRow(line)] });
      continue;
    }
    if (line.startsWith(">")) {
      flushParagraph();
      const previous = blocks.at(-1);
      const text = line.replace(/^>\s?/, "");
      if (previous?.kind === "quote") previous.text = `${previous.text} ${text}`;
      else blocks.push({ kind: "quote", text });
      continue;
    }
    const previous = blocks.at(-1);
    const isListContinuation = paragraph.length === 0 && previous?.kind === "list" && /^\s{2,}\S/.test(line);
    if (isListContinuation && previous.kind === "list") {
      const last = previous.items.at(-1);
      if (last) last.text = `${last.text} ${line.trim()}`;
      continue;
    }
    paragraph.push(line.trim());
  }
  flushParagraph();
  return blocks;
}

function renderInline(text: string, images: Images): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    const image = IMAGE.exec(part);
    if (image) {
      const [, alt, src] = image;
      const data = src ? images[src] : undefined;
      return data ? (
        <a key={index} className="md-image" href={data} target="_blank" rel="noreferrer">
          <img src={data} alt={alt ?? ""} />
        </a>
      ) : (
        <span key={index} className="muted">
          [ảnh: {alt || src}]
        </span>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 3) return <strong key={index}>{part.slice(2, -2)}</strong>;
    const link = LINK.exec(part);
    if (link) {
      const [, label, href] = link;
      return href && /^https?:\/\//.test(href) ? (
        <a key={index} href={href} target="_blank" rel="noreferrer">
          {label}
        </a>
      ) : (
        <span key={index}>{label}</span>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={index}>{part.slice(1, -1)}</em>;
    return part;
  });
}

function renderBlock(block: Block, index: number, images: Images): ReactNode {
  if (block.kind === "heading") {
    const Tag = `h${Math.min(block.level + 2, 6)}` as "h3" | "h4" | "h5" | "h6";
    return <Tag key={index}>{renderInline(block.text, images)}</Tag>;
  }
  if (block.kind === "paragraph") return <p key={index}>{renderInline(block.text, images)}</p>;
  if (block.kind === "code") return <pre key={index}>{block.text}</pre>;
  if (block.kind === "quote") return <blockquote key={index}>{renderInline(block.text, images)}</blockquote>;
  if (block.kind === "rule") return <hr key={index} />;
  if (block.kind === "table") {
    const [head, ...body] = block.rows;
    return (
      <div key={index} className="md-table">
        <table>
          {head && (
            <thead>
              <tr>{head.map((cell, cellIndex) => <th key={cellIndex}>{renderInline(cell, images)}</th>)}</tr>
            </thead>
          )}
          <tbody>
            {body.map((row, rowIndex) => (
              <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{renderInline(cell, images)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <ul key={index} className="md-list">
      {block.items.map((item, itemIndex) => (
        <li key={itemIndex} className={item.marker ? "ordered" : undefined} data-marker={item.marker ?? undefined} style={{ marginLeft: item.depth * 18 }}>
          {renderInline(item.text, images)}
        </li>
      ))}
    </ul>
  );
}

export function InlineMarkdown({ text }: { text: string }) {
  return <>{renderInline(text, {})}</>;
}

export function Markdown({ text, testId, images = {} }: { text: string; testId?: string; images?: Images }) {
  return (
    <div className="markdown" data-testid={testId}>
      {parseBlocks(text).map((block, index) => renderBlock(block, index, images))}
    </div>
  );
}
