import { Button as ShadcnButton } from "../shadcn/button";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronRight, type LucideIcon } from "lucide-react";

import { createPortal } from "react-dom";
import { MENU_INSET, useContextMenuPosition } from "./useContextMenuPosition";
import { focusMenuCommand } from "./menuNavigation";
import { cn } from "../lib/cn";
import { HomeSidebarList } from "../../components/home/HomeSidebarList";
import { PopoverPanel } from "./PopoverPanel";

const MENU_WIDTH = 176;
const MENU_ITEM_HEIGHT = 34;
const SUBMENU_GAP = 5;
const DEFAULT_INLINE_COLUMNS = 5;
const DEFAULT_GRID_COLUMNS = 2;
const MENU_ICON_SIZE = 14;

export interface ContextMenuInlineAction {
  key: string;
  label: string;
  icon?: LucideIcon;
  glyph?: string;
  active?: boolean;
  disabled?: boolean;
  style?: CSSProperties;
  swatch?: {
    color: string;
    shape?: "dot" | "pill";
  };
  onSelect: () => void;
}

export type ContextMenuAction =
  | {
      type?: "action";
      key?: string;
      label: string;
      icon?: LucideIcon;
      iconColor?: string;
      onSelect: () => void;
      disabled?: boolean;
      tone?: "default" | "danger";
      shortcut?: string;
      group?: string;
      selected?: boolean;
      featured?: boolean;
    }
  | {
      type: "submenu";
      key?: string;
      label: string;
      icon?: LucideIcon;
      actions: ContextMenuAction[];
      disabled?: boolean;
      selected?: boolean;
      featured?: boolean;
    }
  | {
      type: "separator";
      key?: string;
    }
  | {
      type: "inline-actions";
      key?: string;
      actions: ContextMenuInlineAction[];
      ariaLabel?: string;
      columns?: number;
      showLabels?: boolean;
    }
  | {
      type: "quick-actions";
      key?: string;
      actions: ContextMenuInlineAction[];
      ariaLabel?: string;
    }
  | {
      type: "grid-actions";
      key?: string;
      title?: string;
      actions: ContextMenuInlineAction[];
      ariaLabel?: string;
      columns?: number;
    }
  | {
      type: "scroll-actions";
      key?: string;
      actions: Extract<ContextMenuAction, { type?: "action" }>[];
      ariaLabel?: string;
      maxVisibleItems?: number;
    }
  | {
      type: "section-label";
      key?: string;
      label: string;
      icon?: LucideIcon;
      trailingIcon?: LucideIcon;
      trailingLabel?: string;
      trailingDisabled?: boolean;
      onTrailingSelect?: () => void;
    };

function isActionButton(
  action: ContextMenuAction,
): action is Extract<ContextMenuAction, { type?: "action" } | { type: "submenu" }> {
  return (
    action.type !== "separator" &&
    action.type !== "inline-actions" &&
    action.type !== "quick-actions" &&
    action.type !== "grid-actions" &&
    action.type !== "scroll-actions" &&
    action.type !== "section-label"
  );
}

function isActionWithTone(
  action: ContextMenuAction,
): action is Extract<ContextMenuAction, { type?: "action" }> {
  return action.type === undefined || action.type === "action";
}

function groupDangerActions(actions: ContextMenuAction[]) {
  return actions.flatMap((action, index): ContextMenuAction[] => {
    const previous = actions[index - 1];
    if (isActionWithTone(action) && action.tone === "danger" && previous && isActionButton(previous)
      && !(isActionWithTone(previous) && previous.tone === "danger")) {
      return [{ type: "separator" }, action];
    }
    return [action];
  });
}

export function ActionContextMenu({
  x,
  y,
  actions,
  onClose,
  ariaLabel = "操作菜单",
  autoFocus = true,
  wide = false,
  compact = false,
}: {
  x: number;
  y: number;
  actions: ContextMenuAction[];
  onClose: () => void;
  ariaLabel?: string;
  autoFocus?: boolean;
  wide?: boolean;
  compact?: boolean;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
        onClose();
      }
    };

    const handleScroll = (event: Event) => {
      if (menuRef.current && event.composedPath().includes(menuRef.current)) {
        return;
      }

      onClose();
    };

    const handleClose = () => {
      onClose();
    };

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleClose);
    window.addEventListener("blur", handleClose);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleClose);
      window.removeEventListener("blur", handleClose);
    };
  }, [onClose]);

  const position = useContextMenuPosition(menuRef, x, y, wide ? 292 : compact ? 140 : MENU_WIDTH);
  return createPortal(
    <PopoverPanel
      ref={menuRef}
      onPointerDown={event => event.stopPropagation()}
      className="context-menu__panel fixed z-[80] rounded-[8px] border p-1 outline-none backdrop-blur-[18px]"
      style={position}
      onClick={event => event.stopPropagation()}
    >
      <ActionContextMenuLevel
        actions={groupDangerActions(actions)}
        ariaLabel={ariaLabel}
        autoFocus={autoFocus}
        onClose={onClose}
      />
    </PopoverPanel>, document.body,
  );
}

function ActionContextMenuLevel({
  actions,
  ariaLabel,
  autoFocus = false,
  onBack,
  onClose,
}: {
  actions: ContextMenuAction[];
  ariaLabel?: string;
  autoFocus?: boolean;
  onBack?: () => void;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [openSubmenuIndex, setOpenSubmenuIndex] = useState<number | null>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties>({});
  const [enterSubmenu, setEnterSubmenu] = useState(false);

  const nested = onBack !== undefined;
  const navigationItems = () => Array.from(scrollRef.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? []);
  useLayoutEffect(() => {
    if (!autoFocus || menuRef.current?.contains(document.activeElement)) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const target = nested ? navigationItems()[0] ?? menuRef.current : menuRef.current;
    target?.focus({ preventScroll: true });
  }, [autoFocus, nested]);

  function openSubmenu(index: number, keyboard = false) {
    setEnterSubmenu(keyboard);
    setOpenSubmenuIndex(index);
  }

  useLayoutEffect(() => {
    if (openSubmenuIndex === null) return;
    const anchor = itemRefs.current[openSubmenuIndex];
    const level = menuRef.current;
    const child = submenuRef.current;
    if (!anchor || !level || !child) return;
    const place = () => {
      const rect = level.getBoundingClientRect();
      const spaceRight = window.innerWidth - rect.right - MENU_INSET;
      const spaceLeft = rect.left - MENU_INSET;
      const left = spaceRight < child.offsetWidth + SUBMENU_GAP && spaceLeft > spaceRight;
      const room = left ? spaceLeft : spaceRight;
      // If neither side fits, overlap the parent only as far as necessary.
      const offset = Math.min(SUBMENU_GAP, room - child.offsetWidth);
      const top = Math.max(MENU_INSET, Math.min(anchor.getBoundingClientRect().top - 4,
        window.innerHeight - child.offsetHeight - MENU_INSET));
      setPlacement({ [left ? "right" : "left"]: `calc(100% + ${offset}px)`, top: top - rect.top });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(child);
    return () => observer.disconnect();
  }, [openSubmenuIndex]);

  const activeSubmenu =
    openSubmenuIndex === null ? null : actions[openSubmenuIndex]?.type === "submenu"
      ? actions[openSubmenuIndex]
      : null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      className="context-menu__list relative outline-none"
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onScrollCapture={event => {
        if (event.target === scrollRef.current) setOpenSubmenuIndex(null);
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        const key = event.key;
        if (key === "Escape" || (key === "ArrowLeft" && onBack)) {
          event.preventDefault();
          event.stopPropagation();
          if (onBack) onBack();
          else {
            onClose();
            opener.current?.focus({ preventScroll: true });
          }
          return;
        }
        if (key === "ArrowRight" || key === "Enter" || key === " ") {
          const index = itemRefs.current.findIndex(item => item === document.activeElement);
          if (actions[index]?.type === "submenu") {
            event.preventDefault();
            event.stopPropagation();
            openSubmenu(index, true);
          }
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
        event.preventDefault();
        event.stopPropagation();
        setOpenSubmenuIndex(null);
        focusMenuCommand(navigationItems(), key);
      }}
    >
      <HomeSidebarList scrollRef={scrollRef} label={`${ariaLabel}列表`}>
      {actions.map((action, index) => {
        if (action.type === "separator") {
          return (
            <div
              key={action.key ?? `separator-${index}`}
              role="separator"
              className="my-0.5 h-px bg-[color-mix(in_srgb,var(--color-border)_88%,transparent)]"
            />
          );
        }

        if (action.type === "section-label") {
          return (
            <div
              key={action.key ?? `section-label-${index}`}
              className="context-menu__section-label flex min-h-5 items-center gap-1.5 px-1.5 text-[11px] font-medium text-text-soft"
              onMouseEnter={() => setOpenSubmenuIndex(null)}
            >
              {action.icon ? (
                <span className="flex w-3.5 shrink-0 items-center justify-center">
                  <action.icon size={MENU_ICON_SIZE} />
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate">{action.label}</span>
              {action.trailingIcon ? (
                <ShadcnButton variant="layout" size="layout"
                  type="button"
                  className="context-menu__section-label-action flex h-5 w-5 items-center justify-center rounded-[5px] text-text-soft outline-none transition-colors hover:bg-bg-hover hover:text-text focus-visible:bg-bg-hover focus-visible:text-text disabled:cursor-not-allowed disabled:text-text-disabled"
                  aria-label={action.trailingLabel ?? action.label}
                  title={action.trailingLabel ?? action.label}
                  disabled={action.trailingDisabled}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (action.trailingDisabled) {
                      return;
                    }
                    action.onTrailingSelect?.();
                  }}
                >
                  <action.trailingIcon size={MENU_ICON_SIZE} />
                </ShadcnButton>
              ) : null}
            </div>
          );
        }

        if (action.type === "quick-actions") {
          return (
            <div
              key={action.key ?? `quick-actions-${index}`}
              role="group"
              aria-label={action.ariaLabel ?? "快捷操作"}
              className="context-menu__quick-actions grid gap-0.5"
              style={{ gridTemplateColumns: `repeat(${Math.max(action.actions.length, 1)}, minmax(0, 1fr))` }}
              onMouseEnter={() => setOpenSubmenuIndex(null)}
            >
              {action.actions.map((inlineAction) => (
                <ShadcnButton variant="layout" size="layout"
                  key={inlineAction.key}
                  type="button"
                  className={cn(
                    "context-menu__quick-action flex h-[1.375rem] items-center justify-center gap-0.5 rounded-[5px] px-1 text-[11px] text-text-muted outline-none transition-colors",
                    inlineAction.disabled
                      ? "cursor-not-allowed text-text-disabled"
                      : "hover:bg-bg-hover hover:text-text focus-visible:bg-bg-hover focus-visible:text-text",
                    inlineAction.active ? "bg-bg-muted text-text" : "",
                  )}
                  disabled={inlineAction.disabled}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (inlineAction.disabled) {
                      return;
                    }
                    onClose();
                    inlineAction.onSelect();
                  }}
                >
                  {inlineAction.icon ? <inlineAction.icon size={MENU_ICON_SIZE} /> : null}
                  {inlineAction.glyph ? <span aria-hidden="true">{inlineAction.glyph}</span> : null}
                  <span className="truncate">{inlineAction.label}</span>
                </ShadcnButton>
              ))}
            </div>
          );
        }

        if (action.type === "inline-actions") {
          const columns = action.columns ?? DEFAULT_INLINE_COLUMNS;
          return (
            <div
              key={action.key ?? `inline-actions-${index}`}
              role="group"
              aria-label={action.ariaLabel ?? "格式操作"}
              className="context-menu__inline-actions grid gap-0.5 px-0.5"
              style={{ gridTemplateColumns: `repeat(${Math.max(columns, 1)}, minmax(0, 1fr))` }}
              onMouseEnter={() => setOpenSubmenuIndex(null)}
            >
              {action.actions.map((inlineAction) => (
                <ShadcnButton variant="layout" size="layout"
                  key={inlineAction.key}
                  type="button"
                  aria-pressed={inlineAction.active}
                  aria-label={inlineAction.label}
                  title={inlineAction.label}
                  disabled={inlineAction.disabled}
                  className={cn(
                    "context-menu__inline-action flex aspect-square w-full min-w-0 items-center justify-center rounded-[5px] border border-transparent bg-transparent p-0 text-text-muted transition-colors outline-none",
                    inlineAction.swatch ? "px-2" : "",
                    inlineAction.disabled
                      ? "cursor-not-allowed text-text-soft"
                      : "hover:bg-bg-hover hover:text-text focus-visible:bg-bg-hover focus-visible:text-text",
                    inlineAction.active
                      ? "border-border bg-bg-muted text-text"
                      : "",
                  )}
                  style={inlineAction.style}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (inlineAction.disabled) {
                      return;
                    }

                    onClose();
                    inlineAction.onSelect();
                  }}
                >
                  {inlineAction.swatch ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "block shrink-0 shadow-[inset_0_1px_0_color-mix(in_srgb,white_28%,transparent),0_0_0_1px_color-mix(in_srgb,var(--swatch-color)_18%,transparent)]",
                        inlineAction.swatch.shape === "dot"
                          ? "h-3 w-3 rounded-full"
                          : "h-3 w-full rounded-full",
                      )}
                      style={
                        {
                          "--swatch-color": inlineAction.swatch.color,
                          background:
                            "linear-gradient(180deg, color-mix(in srgb, var(--swatch-color) 88%, white 12%) 0%, var(--swatch-color) 100%)",
                        } as CSSProperties
                      }
                    />
                  ) : inlineAction.icon ? (
                    <inlineAction.icon size={MENU_ICON_SIZE} />
                  ) : inlineAction.glyph ? (
                    <span className="text-[11px] font-semibold leading-none" aria-hidden="true">
                      {inlineAction.glyph}
                    </span>
                  ) : null}
                  {action.showLabels ? (
                    <span className="w-full truncate text-center text-[11px] leading-none">
                      {inlineAction.label}
                    </span>
                  ) : null}
                </ShadcnButton>
              ))}
            </div>
          );
        }

        if (action.type === "grid-actions") {
          const columns = action.columns ?? DEFAULT_GRID_COLUMNS;
          return (
            <div
              key={action.key ?? `grid-actions-${index}`}
              role="group"
              aria-label={action.ariaLabel ?? action.title ?? "网格操作"}
              className="context-menu__grid-actions grid gap-0.5"
              onMouseEnter={() => setOpenSubmenuIndex(null)}
            >
              {action.title ? (
                <div className="px-1.5 pb-0.5 pt-0.5 text-[11px] font-medium text-text-soft">
                  {action.title}
                </div>
              ) : null}
              <div
                className="grid gap-0.5"
                style={{
                  gridTemplateColumns: `repeat(${Math.max(columns, 1)}, minmax(0, 1fr))`,
                }}
              >
                {action.actions.map((gridAction) => (
                  <ShadcnButton variant="layout" size="layout"
                    key={gridAction.key}
                    type="button"
                    className={cn(
                      "context-menu__grid-action flex h-[1.625rem] min-w-0 items-center gap-1 rounded-[5px] px-1.5 text-left text-[11px] text-text-muted outline-none transition-colors",
                      gridAction.disabled
                        ? "cursor-not-allowed text-text-disabled"
                        : "hover:bg-bg-hover hover:text-text focus-visible:bg-bg-hover focus-visible:text-text",
                      gridAction.active ? "bg-bg-muted text-text" : "",
                    )}
                    disabled={gridAction.disabled}
                    aria-label={gridAction.label}
                    title={gridAction.label}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      if (gridAction.disabled) {
                        return;
                      }
                      onClose();
                      gridAction.onSelect();
                    }}
                  >
                    <span className="flex w-3.5 shrink-0 items-center justify-center">
                      {gridAction.icon ? (
                        <gridAction.icon size={MENU_ICON_SIZE} />
                      ) : gridAction.glyph ? (
                        <span className="text-[11px] font-medium leading-none" aria-hidden="true">
                          {gridAction.glyph}
                        </span>
                      ) : null}
                    </span>
                    <span className="min-w-0 truncate">{gridAction.label}</span>
                  </ShadcnButton>
                ))}
              </div>
            </div>
          );
        }

        if (action.type === "scroll-actions") {
          const maxVisibleItems = action.maxVisibleItems ?? 3;
          return (
            <div
              key={action.key ?? `scroll-actions-${index}`}
              role="group"
              aria-label={action.ariaLabel ?? "滚动操作"}
              className="context-menu__scroll-actions flex min-h-0 flex-col pr-0.5"
              style={{ maxHeight: maxVisibleItems * MENU_ITEM_HEIGHT }}
              onMouseEnter={() => setOpenSubmenuIndex(null)}
            >
              <HomeSidebarList label={action.ariaLabel ?? "滚动操作列表"}>
              <div className="grid gap-0.5">
                {action.actions.map((scrollAction) => (
                  <ShadcnButton variant="layout" size="layout"
                    key={scrollAction.key ?? scrollAction.label}
                    aria-label={scrollAction.label}
                    title={scrollAction.label}
                    data-selected={scrollAction.selected ? "true" : undefined}
                    type="button"
                    role="menuitem"
                    className={cn(
                      "context-menu__item flex min-h-7 w-full items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-[11px] transition-colors outline-none",
                      scrollAction.disabled
                        ? "cursor-not-allowed text-text-soft"
                        : "text-text-muted hover:bg-bg-hover hover:text-text focus-visible:bg-bg-hover focus-visible:text-text",
                    )}
                    disabled={scrollAction.disabled}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      if (scrollAction.disabled) {
                        return;
                      }
                      onClose();
                      scrollAction.onSelect();
                    }}
                  >
                    <span className="flex w-3.5 shrink-0 items-center justify-center">
                      {scrollAction.icon ? <scrollAction.icon size={MENU_ICON_SIZE} /> : null}
                    </span>
                    <span className="min-w-0 flex-1 break-words">{scrollAction.label}</span>
                    {scrollAction.selected && <Check size={MENU_ICON_SIZE} aria-hidden="true" className="shrink-0 text-text" />}
                    {scrollAction.shortcut && <span aria-hidden="true" className="shrink-0 text-caption text-text-soft">{scrollAction.shortcut}</span>}
                  </ShadcnButton>
                ))}
              </div>
              </HomeSidebarList>
            </div>
          );
        }

        return (
          <ShadcnButton variant="layout" size="layout"
            key={action.key ?? action.label}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
            role="menuitem"
            aria-haspopup={action.type === "submenu" ? "menu" : undefined}
            aria-expanded={action.type === "submenu" ? openSubmenuIndex === index : undefined}
            data-tone={isActionWithTone(action) ? action.tone : undefined}
            data-featured={action.featured ? "true" : undefined}
            data-selected={action.selected ? "true" : undefined}
            className={cn(
              "context-menu__item flex min-h-7 w-full items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-[11px] transition-colors outline-none",
              action.featured ? "bg-bg-muted text-text" : "bg-transparent",
              isActionButton(action) && action.disabled
                ? "cursor-not-allowed text-text-soft"
                : "text-text-muted hover:bg-bg-hover hover:text-text focus-visible:bg-bg-hover focus-visible:text-text",
              action.type === "submenu" && openSubmenuIndex === index
                ? "bg-bg-hover text-text"
                : "",
              isActionWithTone(action) && action.tone === "danger"
                ? "text-danger hover:bg-[color-mix(in_srgb,var(--color-danger)_9%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--color-danger)_9%,transparent)]"
                : "",
            )}
            disabled={isActionButton(action) ? action.disabled : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => {
              if (action.type === "submenu" && !action.disabled) {
                openSubmenu(index);
                return;
              }

              setOpenSubmenuIndex(null);
            }}
            onClick={() => {
              if (action.type === "submenu") {
                if (!action.disabled) {
                  openSubmenu(index);
                }
                return;
              }

              onClose();
              action.onSelect();
            }}
          >
            <span className="flex w-3.5 shrink-0 items-center justify-center">
              {action.icon ? <action.icon size={MENU_ICON_SIZE} color={isActionWithTone(action) ? action.iconColor : undefined} /> : null}
            </span>
            <span className="min-w-0 flex-1 truncate">{action.label}</span>
            <span className="flex shrink-0 items-center gap-2">
              {action.selected ? (
                <span className="text-text">
                  <Check size={MENU_ICON_SIZE} />
                </span>
              ) : null}
              {action.type === "submenu" ? (
                <span className="text-text-soft">
                  <ChevronRight size={MENU_ICON_SIZE} />
                </span>
              ) : action.shortcut ? (
                <span className="text-caption classic:text-[10px] classic:leading-[inherit] classic:uppercase classic:tracking-[0.06em] text-text-soft">
                  {action.shortcut}
                </span>
              ) : null}
            </span>
          </ShadcnButton>
        );
      })}
      </HomeSidebarList>
      {activeSubmenu ? (
        <div ref={submenuRef} className="absolute z-[81] w-[11rem] max-w-[calc(100vw-24px)]" style={placement}>
          <PopoverPanel className="context-menu__submenu-panel w-full rounded-[8px] border p-1 backdrop-blur-[18px]">
            <ActionContextMenuLevel
              key={openSubmenuIndex}
              autoFocus={enterSubmenu}
              onBack={() => {
                if (openSubmenuIndex !== null) itemRefs.current[openSubmenuIndex]?.focus({ preventScroll: true });
                setOpenSubmenuIndex(null);
              }}
              actions={groupDangerActions(activeSubmenu.actions)}
              ariaLabel={`${activeSubmenu.label} 子菜单`}
              onClose={onClose}
            />
          </PopoverPanel>
        </div>
      ) : null}
    </div>
  );
}
