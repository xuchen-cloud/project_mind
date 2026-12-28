import { Button as LayoutButton } from "../../ui/shadcn/button";
import { SlidersHorizontal } from "lucide-react";
import "./modern-project-nav.css";

export function DirectoryFilter({ active, open, onChange }: {
  active: boolean;
  open: boolean;
  onChange: (open: boolean) => void;
}) {
  return <LayoutButton variant="layout" size="layout" type="button" aria-label={active ? "筛选目录（已启用）" : "筛选目录"} title="筛选目录"
    aria-expanded={open} data-active={active} onClick={() => onChange(!open)}>
    <SlidersHorizontal size={14} /><span>筛选</span>{active && <i aria-hidden="true" />}
  </LayoutButton>;
}
