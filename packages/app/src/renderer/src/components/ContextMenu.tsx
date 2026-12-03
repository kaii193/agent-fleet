import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface ContextMenuItem {
  label: string;
  onSelect: () => void;
  tone?: "danger";
  separatorBefore?: boolean;
}

export interface ContextMenuState {
  x: number;
  y: number;
  title: string;
  items: readonly ContextMenuItem[];
}

const EDGE_GAP = 8;

export function ContextMenu({ menu, onClose }: { menu: ContextMenuState; onClose: () => void }) {
  const element = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const box = element.current?.getBoundingClientRect();
    if (!box) return;
    setPosition({
      left: Math.max(EDGE_GAP, Math.min(menu.x, window.innerWidth - box.width - EDGE_GAP)),
      top: Math.max(EDGE_GAP, Math.min(menu.y, window.innerHeight - box.height - EDGE_GAP)),
    });
  }, [menu.x, menu.y]);

  useEffect(() => {
    element.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const closeOnOutside = (event: MouseEvent) => {
      if (!element.current?.contains(event.target as Node)) onClose();
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("mousedown", closeOnOutside);
    window.addEventListener("keydown", closeOnKey, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    document.addEventListener("scroll", onClose, true);
    return () => {
      window.removeEventListener("mousedown", closeOnOutside);
      window.removeEventListener("keydown", closeOnKey, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
      document.removeEventListener("scroll", onClose, true);
    };
  }, [onClose]);

  return (
    <div ref={element} className="context-menu" role="menu" aria-label={menu.title} style={position} data-testid="context-menu">
      <div className="context-menu-title">{menu.title}</div>
      {menu.items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={["context-menu-item", item.tone === "danger" ? "danger" : "", item.separatorBefore ? "separated" : ""].filter(Boolean).join(" ")}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
