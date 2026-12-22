import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useModernLayout } from "../../state/layout-mode";
import { PanelRight, X } from "lucide-react";
import { IconButton } from "../../ui/components/IconButton";
import { ResizeHandle } from "../../ui/components/ResizeHandle";
import {
  TODO_RAIL_WIDTH_MAX_PX,
  TODO_RAIL_WIDTH_MIN_PX,
  useUiStore,
} from "../../state/ui-store";
import { MOTION_DURATION_MS } from "../../ui/motion";
import "./right-sidebar.css";
import "./layout-panel-actions.css";

/** The shell owns visibility, so TodoRail stays mounted with its draft during dismissal. */
export const RightSidebarHostedContext = createContext<{ closeAction: ReactNode; projectName?: string } | null>(null);

export function RightSidebar({
  children,
  showToggle = false,
  projectName,
  conversation,
}: {
  children: ReactNode;
  showToggle?: boolean;
  projectName?: string;
  conversation?: { open: boolean; onClose: () => void };
}) {
  const {
    todoRailCollapsed,
    todoRailMode,
    todoRailWidthPx,
    conversationWidthPx,
    setConversationWidthPx,
    setTodoRailCollapsed,
    setTodoRailWidthPx,
  } = useUiStore();
  const modern = useModernLayout();
  const open = conversation?.open ?? !todoRailCollapsed;
  const mode = todoRailMode;
  const width = conversation ? conversationWidthPx : todoRailWidthPx;
  const closeConversation = conversation?.onClose;
  const [visited, setVisited] = useState(open);
  const surface = useRef<HTMLDivElement>(null);
  const internalEvents = useRef(new WeakSet<Event>());
  const previousBounds = useRef<DOMRect | null>(null);
  const previousMode = useRef(mode);
  const modeAnimation = useRef<Animation | null>(null);
  const restoreToggleFocus = useRef(false);

  useLayoutEffect(() => {
    if (!open && restoreToggleFocus.current) {
      restoreToggleFocus.current = false;
      document
        .querySelector<HTMLButtonElement>(
          conversation ? "[data-conversation-toggle]" : modern ? "[data-todo-sidebar-toggle]" : "[data-right-sidebar-toggle]",
        )
        ?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (open) setVisited(true);
  }, [open]);
  useLayoutEffect(() => {
    const node = surface.current;
    if (!node) return;
    if (previousMode.current !== mode) modeAnimation.current?.cancel();
    const bounds = node.getBoundingClientRect();
    const before = previousBounds.current;
    if (
      open &&
      before &&
      previousMode.current !== mode &&
      !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      modeAnimation.current =
        node.animate?.(
          [
            {
              transform: `translate(${before.left - bounds.left}px, ${before.top - bounds.top}px) scale(${before.width / bounds.width}, ${before.height / bounds.height})`,
            },
            { transform: "none" },
          ],
          {
            duration: MOTION_DURATION_MS.deliberate,
            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
          },
        ) ?? null;
    }
    previousBounds.current = bounds;
    previousMode.current = mode;
  }, [open, mode, width]);

  useEffect(() => () => modeAnimation.current?.cancel(), []);

  useEffect(() => {
    if (!open || mode !== "floating") return;
    const close = () => {
      if (closeConversation) closeConversation();
      else setTodoRailCollapsed(true);
    };
    const belongsToSidebar = (event: Event) =>
      internalEvents.current.has(event) ||
      (event.target instanceof Element &&
        Boolean(event.target.closest("[data-right-sidebar-toggle]")));
    const dismiss = (event: Event) => {
      if (!belongsToSidebar(event)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      restoreToggleFocus.current = true;
      close();
    };
    // React capture marks events from both descendants and their Portals before
    // native bubbling reaches document. A picker is still part of this sidebar.
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open, mode, closeConversation, setTodoRailCollapsed]);

  return (
    <>
      {showToggle && !open ? (
        <IconButton
          className="workspace-right-sidebar__toggle"
          data-right-sidebar-toggle
          aria-label="切换右侧栏"
          aria-expanded={false}
          onClick={() => setTodoRailCollapsed(false)}
        >
          <PanelRight size={16} />
        </IconButton>
      ) : null}
      <section
        aria-label={conversation ? "会话侧栏" : "右侧栏"}
        aria-hidden={!open}
        inert={!open}
        className="workspace-right-sidebar"
        data-panel={conversation ? "conversation" : "todo"}
        data-mode={mode}
        data-open={open}
        style={
          { "--right-sidebar-width": `${width}px` } as CSSProperties
        }
        onClickCapture={() => {
          previousBounds.current =
            surface.current?.getBoundingClientRect() ?? null;
        }}
        onPointerDownCapture={(event) =>
          internalEvents.current.add(event.nativeEvent)
        }
        onFocusCapture={(event) =>
          internalEvents.current.add(event.nativeEvent)
        }
      >
        <div ref={surface} className="workspace-right-sidebar__surface">
          <ResizeHandle
            label={conversation ? "调整会话宽度" : "调整 Todo Rail 宽度"}
            edge="left"
            value={width}
            min={TODO_RAIL_WIDTH_MIN_PX}
            max={TODO_RAIL_WIDTH_MAX_PX}
            onChange={conversation ? setConversationWidthPx : setTodoRailWidthPx}
            className="workspace-right-sidebar__resize"
          />
          {conversation ? children : <RightSidebarHostedContext.Provider value={{
            projectName,
            closeAction: modern ? (
              <IconButton aria-label="关闭待办" title="关闭待办" size="sm" onClick={() => {
                restoreToggleFocus.current = true;
                setTodoRailCollapsed(true);
              }}>
                <X size={16} />
              </IconButton>
            ) : null,
          }}>
            {visited || open ? children : null}
          </RightSidebarHostedContext.Provider>}
        </div>
      </section>
    </>
  );
}
