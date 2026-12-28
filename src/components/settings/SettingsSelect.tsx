import { Button as ShadcnButton } from "../../ui/shadcn/button";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { AnchoredPicker } from "../../ui/components/AnchoredPicker";
import { HomeSidebarList } from "../home/HomeSidebarList";

export interface SettingsOption {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
}

export function SettingsSelect({ label, value, options, disabled, describedBy, onChange }: {
  label: string;
  value: string;
  options: readonly SettingsOption[];
  disabled?: boolean;
  describedBy?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const hovered = useRef<number | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const hasAlternative = options.some(option => !option.disabled && option.value !== value);
  const open = active !== null && !disabled && hasAlternative;
  useEffect(() => {
    if (!hasAlternative || disabled) setActive(null);
  }, [hasAlternative, disabled]);
  const selected = options.findIndex(option => option.value === value);
  const enabled = options.flatMap((option, index) => option.disabled ? [] : [index]);
  const initial = enabled.includes(selected) ? selected : enabled[0];
  const current = options[selected];
  const caption = current?.group ? `${current.group} / ${current.label}` : current?.label;

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!anchor.current?.contains(target) && !list.current?.contains(target)) setActive(null);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [open]);
  useLayoutEffect(() => {
    if (active !== null && active !== hovered.current) document.getElementById(`${id}-${active}`)?.scrollIntoView?.({block: "nearest"});
  }, [active, id]);
  const choose = (option?: SettingsOption) => {
    if (!option || option.disabled) return;
    setActive(null);
    if (option.value !== value) onChange(option.value);
  };
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    hovered.current = null;
    const key = event.key;
    if (key === "Tab") { setActive(null); return; }
    if (key === "Escape" && !open) return;
    if (!["Escape", "Enter", " ", "ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "Escape") setActive(null);
    else if (key === "Home") setActive(enabled[0]);
    else if (key === "End") setActive(enabled[enabled.length - 1]);
    else if (active === null) setActive(initial);
    else if (key === "Enter" || key === " ") choose(options[active]);
    else setActive(enabled[(enabled.indexOf(active) + (key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length]);
  }
  return <>
    <ShadcnButton type="button" variant="outline" className="settings-select" data-fixed={!hasAlternative || undefined} ref={anchor} role="combobox"
      aria-label={label} aria-describedby={describedBy} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open ? `${id}-${active}` : undefined}
      disabled={disabled || !hasAlternative} value={value} title={caption}
      onClick={() => {
        hovered.current = null;
        anchor.current?.focus({ preventScroll: true });
        setActive(open ? null : initial);
      }}
      onKeyDown={onKeyDown}>
      <span className="truncate">{caption ?? "暂无可选项"}</span>{hasAlternative && !disabled && <ChevronDown size={14} aria-hidden="true" />}
    </ShadcnButton>
    {open && <AnchoredPicker anchorRef={anchor}>
      <div className="settings-select-popup context-menu__panel" ref={list} id={id}
        role="listbox" aria-label={label+"选项列表"} style={{ width: anchor.current?.offsetWidth }}
        onMouseDown={event => event.preventDefault()}>
        <HomeSidebarList label={label + "选项"}>
          {options.map((option, index) => <div key={option.value}>
            {option.group && option.group !== options[index - 1]?.group && <div className="settings-select-group">{option.group}</div>}
            <div className="context-menu__item" id={`${id}-${index}`} role="option"
              aria-label={option.group ? `${option.group} / ${option.label}` : option.label}
              aria-selected={index === selected} aria-disabled={option.disabled || undefined}
              data-active={active === index || undefined}
              onPointerMove={event => {
                if (event.pointerType !== "mouse" || option.disabled) return;
                hovered.current = index;
                setActive(index);
              }}
              onClick={event => { event.preventDefault(); event.stopPropagation(); choose(option); }}>
              <span>{option.label}</span>{index === selected && <Check size={14} aria-hidden="true" />}
            </div>
          </div>)}
        </HomeSidebarList>
      </div>
    </AnchoredPicker>}
  </>;
}
