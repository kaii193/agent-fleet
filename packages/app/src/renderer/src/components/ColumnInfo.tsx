import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BoardColumn } from "../board-groups";

interface ColumnInfoProps {
  column: BoardColumn;
  isOpen: boolean;
  onHover: (isInside: boolean) => void;
  onToggle: () => void;
  onClose: () => void;
}

interface Size {
  width: number;
  height: number;
}

type Anchor = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

const EDGE_GAP = 8;

function clampToWindow(start: number, length: number, windowLength: number): number {
  return Math.max(EDGE_GAP, Math.min(start, windowLength - length - EDGE_GAP));
}

export function placePanel(anchor: Anchor, panel: Size, viewport: Size): { left: number; top: number } {
  const left = clampToWindow(anchor.left, panel.width, viewport.width);
  if (anchor.bottom + panel.height <= viewport.height - EDGE_GAP) return { left, top: anchor.bottom };
  if (anchor.top - panel.height >= EDGE_GAP) return { left, top: anchor.top - panel.height };
  const top = clampToWindow(anchor.top, panel.height, viewport.height);
  if (anchor.right + panel.width <= viewport.width - EDGE_GAP) return { left: anchor.right, top };
  if (anchor.left - panel.width >= EDGE_GAP) return { left: anchor.left - panel.width, top };
  return { left, top };
}

export function ColumnInfo({ column, isOpen, onHover, onToggle, onClose }: ColumnInfoProps) {
  const wrapper = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const panelId = `column-info-panel-${column.key}`;

  useLayoutEffect(() => {
    if (!isOpen || !button.current || !panel.current) return;
    setPosition(placePanel(button.current.getBoundingClientRect(), panel.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }));
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const closeOnOutside = (event: MouseEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) onClose();
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      onClose();
    };
    const closeWhenIconScrolls = (event: Event) => {
      if ((event.target as Node).contains(wrapper.current)) onClose();
    };
    window.addEventListener("mousedown", closeOnOutside);
    window.addEventListener("keydown", closeOnKey, true);
    window.addEventListener("resize", onClose);
    document.addEventListener("scroll", closeWhenIconScrolls, true);
    return () => {
      window.removeEventListener("mousedown", closeOnOutside);
      window.removeEventListener("keydown", closeOnKey, true);
      window.removeEventListener("resize", onClose);
      document.removeEventListener("scroll", closeWhenIconScrolls, true);
    };
  }, [isOpen, onClose]);

  return (
    <span
      ref={wrapper}
      className="column-info"
      lang="vi"
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onBlur={(event) => {
        if (isOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
    >
      <button
        ref={button}
        type="button"
        className="column-info-button"
        aria-label={`Giải thích cột ${column.title}`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        aria-describedby={isOpen ? panelId : undefined}
        data-testid={`column-info-button-${column.key}`}
        onClick={onToggle}
      >
        <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5.5M12 7.5v.01" />
        </svg>
      </button>
      {isOpen && (
        <div ref={panel} id={panelId} className="column-info-panel" style={position} data-testid={panelId}>
          <p className="column-info-title">{column.title}</p>
          <p>{column.info.meaning}</p>
          <p className="column-info-action" data-testid="column-info-action">
            {column.info.action}
          </p>
          <dl>
            {column.groups.map((group) => (
              <div key={group.key}>
                <dt>{group.title}</dt>
                <dd>{group.info}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </span>
  );
}
