import { Button as ShadcnButton } from "../shadcn/button";
import "./sidebar-tabs.css";
import { Toggle } from "../shadcn/toggle";
import { Tabs, TabsList, TabsTrigger } from "../shadcn/tabs";
import { useRef, type CSSProperties, type ReactNode } from "react";

import { cn } from "../lib/cn";
import { getRovingTabTargetIndex } from "../rovingTabs";

type ChoiceValue = string | number;

export interface SidebarChoice<TValue extends ChoiceValue> {
  value: TValue;
  label: ReactNode;
  id?: string;
  controls?: string;
}

interface SidebarTabsProps<TValue extends ChoiceValue> {
  appearance?: "default" | "directory";
  className?: string;
  ariaLabel: string;
  value: TValue;
  options: ReadonlyArray<SidebarChoice<TValue>>;
  onValueChange: (value: TValue) => void;
}

export function SidebarTabs<TValue extends ChoiceValue>({
  ariaLabel,
  appearance = "default",
  className,
  value,
  options,
  onValueChange,
}: SidebarTabsProps<TValue>) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function selectAndFocus(index: number) {
    const option = options[index];
    if (!option) return;

    onValueChange(option.value);
    tabRefs.current[index]?.focus();
  }

  if (appearance === "directory") return (
    <Tabs value={String(value)} onValueChange={next => {
      const option = options.find(option => String(option.value) === next);
      if (option) onValueChange(option.value);
    }} asChild>
      <TabsList aria-label={ariaLabel} className={cn("grid shrink-0 grid-cols-[repeat(var(--sidebar-tab-count),minmax(0,1fr))] directory-tabs", className)} style={{ "--sidebar-tab-count": options.length } as CSSProperties}>
        {options.map(option => <TabsTrigger key={option.value} value={String(option.value)} id={option.id} aria-controls={option.controls}
          className="directory-tabs__tab"
          onClick={event => event.currentTarget.focus()}
          onMouseDown={event => {
            // Automatic activation already selects on focus. Avoid a second change on mousedown.
            if (event.button !== 0 || event.ctrlKey) return;
            event.preventDefault();
            event.currentTarget.focus();
          }}>
          {option.label}
        </TabsTrigger>)}
      </TabsList>
    </Tabs>
  );

  return (
    <div
      className={cn("grid shrink-0 grid-cols-[repeat(var(--sidebar-tab-count),minmax(0,1fr))] rounded-[var(--radius-8)] p-1 bg-bg", className)}
      style={{ "--sidebar-tab-count": options.length } as CSSProperties}
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
    >
      {options.map((option, index) => {
        const selected = option.value === value;

        return (
          <ShadcnButton variant="layout" size="layout"
            key={option.value}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={option.id}
            aria-controls={option.controls}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={cn(
              "rounded-[var(--radius-6)] px-2 py-1.5 text-ui font-medium",
              selected
                ? "bg-bg-subtle text-text shadow-[var(--shadow-sm)]"
                : "text-text-soft hover:text-text",
            )}
            onClick={() => onValueChange(option.value)}
            onKeyDown={(event) => {
              const nextIndex = getRovingTabTargetIndex({
                key: event.key,
                currentIndex: index,
                itemCount: options.length,
              });

              if (nextIndex === null) return;
              event.preventDefault();
              selectAndFocus(nextIndex);
            }}
          >
            {option.label}
          </ShadcnButton>
        );
      })}
    </div>
  );
}

interface SidebarFiltersProps<TValue extends ChoiceValue> {
  ariaLabel: string;
  value: TValue | null;
  options: ReadonlyArray<SidebarChoice<TValue>>;
  onValueChange: (value: TValue | null) => void;
}

export function SidebarFilters<TValue extends ChoiceValue>({
  ariaLabel,
  value,
  options,
  onValueChange,
}: SidebarFiltersProps<TValue>) {
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label={ariaLabel}>
      <SidebarFilterButton
        selected={value === null}
        onClick={() => onValueChange(null)}
      >
        全部
      </SidebarFilterButton>
      {options.map((option) => {
        const selected = option.value === value;

        return (
          <SidebarFilterButton
            key={option.value}
            selected={selected}
            onClick={() => onValueChange(selected ? null : option.value)}
          >
            {option.label}
          </SidebarFilterButton>
        );
      })}
    </div>
  );
}

function SidebarFilterButton({
  children,
  selected,
  onClick,
}: {
  children: ReactNode;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <Toggle
      size="sm"
      pressed={selected}
      type="button"
      className={cn(
        "sidebar-filter rounded-[var(--radius-6)] border px-2 py-1 text-caption transition-colors",
        selected
          ? "border-border-strong bg-bg text-text"
          : "border-transparent text-text-soft hover:border-border hover:bg-bg-hover hover:text-text",
      )}
      onPressedChange={onClick}
    >
      {children}
    </Toggle>
  );
}
