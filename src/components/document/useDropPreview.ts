import { useLayoutEffect, useRef, useState } from "react";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { getErrorMessage } from "../../lib/errors";
import { fileDropInputs, inspectFileDrop, type DropChoices, type FileDropPlan } from "../../services/fileDropPlanApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import type { useFileDropReports } from "./useFileDropReports";

type Preview = {
  paths: string[]; parent: string; plan?: FileDropPlan; binding?: AgentWorkspaceBinding; error?: string;
};

// Closing invalidates even an outstanding binding lookup. Native inspection
// is read-only, so its late result can be discarded without a rollback.
export function useDropPreview(scope: string, workspaceRoot: string | undefined, projectId: number | null,
  navigation: AgentWorkspaceBinding | undefined, run: ReturnType<typeof useFileDropReports>["run"]) {
  const [preview, setPreview] = useState<Preview>();
  const request = useRef(0);
  const generation = useRef(0);
  const active = useRef<Preview | undefined>(undefined);
  const close = () => {
    ++request.current;
    active.current = undefined;
    setPreview(undefined);
  };
  useLayoutEffect(() => {
    close();
    return () => { ++generation.current; ++request.current; active.current = undefined; };
  }, [scope]);

  async function check(paths: string[], parent: string, alwaysReview = false) {
    if (!workspaceRoot) return;
    const id = ++request.current;
    const opening = generation.current;
    const pending: Preview = { paths, parent };
    active.current = pending;
    const current = () => request.current === id;
    const show = () => { if (current()) setPreview(pending); };
    // Fast, conflict-free files retain the one-step copy interaction.
    const timer = window.setTimeout(show, 180);
    if (alwaysReview) show();
    try {
      const binding = await recordDocumentApi.bindingGet(workspaceRoot);
      if (!current()) return;
      if (navigation && (navigation.workspaceId !== binding.workspaceId || navigation.generation !== binding.generation)) {
        throw new Error("工作区已切换，请刷新文件列表后再试。");
      }
      const plan = await inspectFileDrop(binding, projectId, parent, paths);
      if (!current()) return;
      window.clearTimeout(timer);
      if (!plan.entries.length) throw new Error("未找到可复制的项目，请检查源文件后再试。");
      if (alwaysReview || plan.entries.some(entry => entry.directory || entry.problem || entry.conflict)) {
        active.current = { ...pending, plan, binding };
        setPreview(active.current);
      } else {
        active.current = undefined;
        setPreview(undefined);
        await run(binding, fileDropInputs(plan, {}, projectId, parent), () => generation.current === opening);
      }
    } catch (reason) {
      if (current()) {
        active.current = { ...pending, error: getErrorMessage(reason) };
        setPreview(active.current);
      }
    } finally { window.clearTimeout(timer); }
  }

  async function confirm(choices: DropChoices) {
    if (!preview?.plan || !preview.binding || active.current !== preview) return;
    const inputs = fileDropInputs(preview.plan, choices, projectId, preview.parent);
    if (!inputs.length) return;
    close();
    const id = request.current;
    const opening = generation.current;
    try { await run(preview.binding, inputs, () => generation.current === opening); }
    catch (reason) {
      if (request.current === id) setPreview({ paths:preview.paths, parent:preview.parent, error:getErrorMessage(reason) });
    }
  }
  return { preview, check, close, confirm };
}
