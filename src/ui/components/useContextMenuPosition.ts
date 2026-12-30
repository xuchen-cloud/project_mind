import { useLayoutEffect, useState, type RefObject } from "react";

export const MENU_INSET = 12;

// Measure layout size, unaffected by the scale animation on entry.
export function useContextMenuPosition(ref: RefObject<HTMLDivElement | null>, x: number, y: number, preferredWidth: number) {
  const [position, setPosition] = useState({ left: x, top: y, height: 0, width: preferredWidth });
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const measure = () => {
      const width = Math.min(preferredWidth, window.innerWidth - 2 * MENU_INSET);
      const height = panel.offsetHeight;
      const left = Math.max(MENU_INSET, Math.min(x, window.innerWidth - width - MENU_INSET));
      const top = Math.max(MENU_INSET, Math.min(y, window.innerHeight - height - MENU_INSET));
      setPosition(old => old.left === left && old.top === top && old.height === height && old.width === width
        ? old : { left, top, height, width });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [ref, x, y, preferredWidth]);
  const { left, top, width, height } = position;
  return {
    left, top, width, maxHeight: "calc(100dvh - 24px)",
    transformOrigin: `${Math.min(width, Math.max(0, x - left))}px ${Math.min(height, Math.max(0, y - top))}px`,
  };
}
