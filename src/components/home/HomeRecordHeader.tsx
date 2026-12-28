import { Button as LayoutButton } from "../../ui/shadcn/button";
import { Ellipsis } from "lucide-react";
import { useModernLayout } from "../../state/layout-mode";
import { useDismissOnOutside } from "../../hooks/useDismissOnOutside";
import { IconButton, PopoverPanel } from "../../ui/components";
import { useId, useState, useRef, type ReactNode } from "react";
import { HomeCover, HomeIdentityIcon, ProjectHomeIcon } from "./HomeCover";
import { useHomeHeadingMotion } from "./useHomeHeadingMotion";

export function HomeRecordHeader({ identityKey, scopeName, title, projectRoot, showCover = true, onOpenHome, children }: {
  identityKey: string; scopeName: string; title: string; projectRoot?: string; showCover?: boolean; onOpenHome: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const visible = useHomeHeadingMotion(ref, identityKey, title || "未命名记录");
  const scopeLink = (docked = false) => <LayoutButton variant="layout" size="layout" type="button" className="home-record-location"
    aria-label={`返回${scopeName}主页`} title={scopeName} tabIndex={docked && !visible ? -1 : undefined} onClick={onOpenHome}>
    {projectRoot ? <ProjectHomeIcon rootPath={projectRoot} size={16} /> : <HomeIdentityIcon name="House" size={16} />}
    <span>{scopeName}</span>
  </LayoutButton>;
  return <>
    {showCover ? <HomeCover identityKey={identityKey} defaultIcon={projectRoot ? "Compass" : "House"}
      title={<div className="home-record-heading">{scopeLink()}{children}</div>} />
      : <header className="home-record-header"><div className="home-record-heading">{scopeLink()}{children}</div></header>}
    <section ref={ref} className="home-quick-note home-record-dock" data-page-heading="true" data-title-visible={visible || undefined} aria-label="笔记标题">
      <div className="home-quick-note__page-heading" aria-hidden={!visible}>
        {scopeLink(true)}
        <h1>{title || "未命名记录"}</h1>
      </div>
    </section>
  </>;
}

export function RecordPageActions({ children }: { children: ReactNode }) {
  const modern = useModernLayout();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const group = useDismissOnOutside<HTMLDivElement>({ enabled: modern && open, onDismiss: () => setOpen(false) });
  if (!modern) return <>{children}</>;
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  return <div className="record-page-actions" ref={group} onKeyDown={event => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }}>
    <IconButton ref={trigger} aria-label="记录操作" title="记录操作" aria-expanded={open}
      aria-controls={id} onClick={() => setOpen(!open)}>
      <Ellipsis size={16} />
    </IconButton>
    <PopoverPanel id={id} role="group" aria-label="记录操作" className="record-page-actions__panel" hidden={!open}
      onClick={event => {
        if (event.target instanceof Element && event.target.closest("button") && event.currentTarget.contains(event.target)) close();
      }}>
      {children}
    </PopoverPanel>
  </div>;
}
