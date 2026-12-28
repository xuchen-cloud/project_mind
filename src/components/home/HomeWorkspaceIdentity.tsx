import { Button as LayoutButton } from "../../ui/shadcn/button";
import { createContext, useContext } from "react";
import { Archive, ChevronsUpDown, Settings } from "lucide-react";
import wordmark from "../../assets/home/norimind-wordmark.svg";

export const HomeWorkspaceActionsContext = createContext<{
  workspaceName: string;
  switchWorkspace: () => void;
  openSettings: () => void;
  openArchivedProjects: () => void;
  showNavigation?: () => void;
} | null>(null);

export function HomeWorkspaceIdentity({ projectName, onOpenProject, onOpenWorkspace }: { projectName?: string; onOpenProject?: () => void; onOpenWorkspace: () => void }) {
  const actions = useContext(HomeWorkspaceActionsContext);
  const workspaceName = actions?.workspaceName ?? "我的工作区";
  return <div className="home-side__brand-copy">
    {projectName !== undefined ? <>
      <LayoutButton variant="layout" size="layout" type="button" className="home-side__identity-title" title={projectName} onClick={onOpenProject}>{projectName}</LayoutButton>
      <LayoutButton variant="layout" size="layout" type="button" className="home-side__identity-subtitle" aria-label={`NoriMind · ${workspaceName}`} title={`NoriMind · ${workspaceName}`} onClick={onOpenWorkspace}><img className="home-side__identity-wordmark" src={wordmark} alt="NoriMind" /><span aria-hidden="true">·</span><span className="home-side__identity-workspace">{workspaceName}</span></LayoutButton>
    </> : <>
      <LayoutButton variant="layout" size="layout" type="button" className="home-side__identity-title" title={workspaceName} onClick={onOpenWorkspace}>{workspaceName}</LayoutButton>
      <span className="home-side__identity-subtitle"><img className="home-side__identity-wordmark" src={wordmark} alt="NoriMind" /></span>
    </>}
  </div>;
}

export function HomeSidebarFooter({ onOpenArchivedProjects }: { onOpenArchivedProjects?: () => void } = {}) {
  const actions = useContext(HomeWorkspaceActionsContext);
  const openArchivedProjects = onOpenArchivedProjects ?? actions?.openArchivedProjects;
  if (!actions && !openArchivedProjects) return null;
  return <div className="home-side__footer" role="group" aria-label="工作区操作">
    {actions ? <LayoutButton variant="layout" size="layout" type="button" className="home-side__footer-workspace" aria-label="切换 Workspace" title="切换工作区" onClick={actions.switchWorkspace}><ChevronsUpDown size={16} /><span>{actions.workspaceName}</span></LayoutButton> : null}
    <LayoutButton variant="layout" size="layout" type="button" className="home-side__workspace-action" aria-label="归档项目" title="归档项目" onClick={openArchivedProjects}><Archive size={16} /></LayoutButton>
    {actions ? <LayoutButton variant="layout" size="layout" type="button" className="home-side__workspace-action" aria-label="设置" title="设置" onClick={actions.openSettings}><Settings size={16} /></LayoutButton> : null}
  </div>;
}
