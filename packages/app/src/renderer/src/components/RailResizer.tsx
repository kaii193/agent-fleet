import type { PointerEvent } from "react";
import { clampRailWidth, DEFAULT_RAIL_WIDTH, saveRailWidth } from "../rail-width";

interface RailResizerProps {
  width: number;
  onResize: (width: number) => void;
}

export function RailResizer({ width, onResize }: RailResizerProps) {
  const beginDrag = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.classList.add("is-resizing");
  };

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    onResize(clampRailWidth(event.clientX));
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    document.body.classList.remove("is-resizing");
    saveRailWidth(clampRailWidth(event.clientX));
  };

  const reset = () => {
    onResize(DEFAULT_RAIL_WIDTH);
    saveRailWidth(DEFAULT_RAIL_WIDTH);
  };

  return (
    <div
      className="rail-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={width}
      title="Drag to resize the sidebar; double-click to reset"
      data-testid="rail-resizer"
      style={{ left: width - 3 }}
      onPointerDown={beginDrag}
      onPointerMove={drag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={reset}
    />
  );
}
