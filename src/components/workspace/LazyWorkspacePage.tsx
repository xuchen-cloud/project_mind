import { lazy, Suspense, type ComponentProps } from "react";

const WorkspacePage = lazy(() => import("./WorkspacePage").then(module => ({ default: module.WorkspacePage })));

export function LazyWorkspacePage(props: ComponentProps<typeof WorkspacePage>) {
  return <Suspense fallback={<div className="p-4 text-ui" role="status">正在打开工作区…</div>}>
    <WorkspacePage {...props} />
  </Suspense>;
}
