import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { PopoverPanel } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "./file-context-menu.css";

import { useContextMenuPosition } from "../../ui/components/useContextMenuPosition";
import { focusMenuCommand } from "../../ui/components/menuNavigation";

/** File actions keep viewport coordinates even inside transformed sidebars. */
export function FileContextMenuPanel({ x, y, menuRef, children, onClose }: {
  x: number; y: number; menuRef: RefObject<HTMLDivElement | null>; children: ReactNode; onClose: () => void;
}) {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const panel = menuRef.current;
    if (!panel || panel.contains(document.activeElement)) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.focus({ preventScroll: true });
  }, [menuRef]);
  const position = useContextMenuPosition(menuRef, x, y, 240);
  return createPortal(<PopoverPanel ref={menuRef}
    className="context-menu__panel file-context-menu__panel fixed z-[80] flex w-[15rem] max-w-[calc(100vw-24px)] flex-col p-1"
    style={position} role="menu" aria-label="文件操作" tabIndex={-1}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        opener.current?.focus({ preventScroll: true });
        return;
      }
      // Tag inputs and chip buttons keep their own editing and selection keys.
      if (event.target !== event.currentTarget && !(event.target instanceof HTMLElement && event.target.closest('[role="menuitem"]'))) return;
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const items = event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled');
      focusMenuCommand(Array.from(items), event.key);
    }}
    data-document-interactive="true" onClick={event => event.stopPropagation()} onContextMenu={event => event.preventDefault()}>
    <HomeSidebarList label="文件操作列表">{children}</HomeSidebarList>
  </PopoverPanel>, document.body);
}
