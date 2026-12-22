import { useEffect, useState } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { getErrorMessage } from "../../lib/errors";
import { notifyProjectFilesChanged } from "../../lib/project-file-navigation";
import { queryKeys } from "../../lib/queryKeys";
import { createFileDropBatch, type FileDropInput, type FileDropOutcome } from "../../services/fileDropApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { useFeedbackStore } from "../../state/feedback-store";
import type { FileDropReport } from "./FileDropResults";

type Report = FileDropReport & { binding: AgentWorkspaceBinding; retry?: () => void };
function sameOpening(a: AgentWorkspaceBinding, b: AgentWorkspaceBinding) {
  return a.workspaceId === b.workspaceId && a.generation === b.generation;
}
function needsConfirmation(item: FileDropOutcome) {
  return !!item.releaseError || (item.status === "error" && item.uncertain);
}

/** Session-only receipts live with the file navigation cache across view remounts. */
export function useFileDropReports(workspaceRoot: string | undefined, fileRootPath: string | undefined,
  projectId: number | null, navigationBinding?: AgentWorkspaceBinding) {
  const client = useQueryClient();
  const key = ["file-drop-results", workspaceRoot, fileRootPath, projectId] as const;
  const { data: reports = [] } = useQuery<Report[]>({ queryKey:key, queryFn:skipToken, gcTime:Infinity });
  const [verified, setVerified] = useState<{ root: string; owner: AgentWorkspaceBinding }>();
  const binding = navigationBinding ?? (verified?.root === workspaceRoot ? verified?.owner : undefined);
  const hasReports = reports.length > 0;
  const [lookupFailure, setLookupFailure] = useState("");
  const [lookupAttempt, setLookupAttempt] = useState(0);
  useEffect(() => {
    if (!workspaceRoot || binding || !hasReports) return;
    setLookupFailure("");
    let cancelled = false;
    void recordDocumentApi.bindingGet(workspaceRoot).then(next => {
      if (!cancelled) setVerified({root:workspaceRoot,owner:next});
    }, reason => {
      if (!cancelled) setLookupFailure(getErrorMessage(reason));
    });
    return () => { cancelled = true; };
  }, [workspaceRoot, binding, hasReports, lookupAttempt]);
  const batches = binding ? reports.filter(report => sameOpening(report.binding, binding)) : [];
  function clear() {
    client.setQueryData<Report[]>(key, prev => prev?.filter(item => item.busy || item.retry));
  }
  async function run(owner: AgentWorkspaceBinding, inputs: FileDropInput[], isCurrent: () => boolean) {
    if (!workspaceRoot || (navigationBinding && !sameOpening(owner, navigationBinding))) {
      throw new Error("工作区已切换，请刷新文件列表后再拖入。");
    }
    const root = workspaceRoot;
    setVerified({root,owner});
    const batch = createFileDropBatch(owner, inputs);
    const id = crypto.randomUUID();
    let running = false;
    let outcomes: FileDropOutcome[] = [];
    const retry = () => { void confirm(true); };
    function update(report: Report) {
      client.setQueryData<Report[]>(key, (prev = []) => {
        // Keep unresolved batches independently. A successful drop must not
        // evict a previous request whose receipt or editor release is pending.
        const existing = prev.findIndex(item => item.id === id);
        if (existing !== -1) return prev.map(item => item.id === id ? report : item);
        return [report, ...prev.filter(item => item.busy || item.retry || item.outcomes.some(outcome =>
          outcome.status === "error" || outcome.result.cleanupWarning))];
      });
    }
    async function confirm(rechecking: boolean) {
      if (running) return;
      running = true;
      const feedback = useFeedbackStore.getState();
      let error: string | undefined;
      try {
        if (rechecking) {
          const current = client.getQueryData<Report[]>(key)?.find(item => item.id === id);
          if (!current?.retry) return;
          for (const toast of feedback.toasts) {
            if (toast.action?.onClick === retry) feedback.dismissToast(toast.id);
          }
          update({...current,busy:true});
          const latest = await recordDocumentApi.bindingGet(root);
          if (!sameOpening(owner, latest)) {
            client.setQueryData<Report[]>(key, prev => prev?.filter(item => !sameOpening(item.binding, owner)));
            feedback.pushToast({tone:"error",title:"工作区已切换，未再次提交拖入操作。"});
            return;
          }
        }
        outcomes = await batch.run();
        if (!rechecking && !isCurrent()) {
          // The original view has gone away. Preserve its receipt under its
          // own binding without refreshing or interrupting the new owner.
          update({ id, binding:owner, outcomes:[...outcomes], busy:false,
            retry:outcomes.some(needsConfirmation) ? retry : undefined });
          return;
        }
        if (outcomes.some(item => item.status === "success")) {
          if (!rechecking && (outcomes.length > 1 || outcomes.some(needsConfirmation))) {
            update({ id, binding:owner, outcomes:[...outcomes], busy:true });
          }
          notifyProjectFilesChanged(projectId, root);
          try {
            await Promise.all([
              client.invalidateQueries({ queryKey: projectId === null ? queryKeys.workspacePage : queryKeys.projectPage(projectId) }, { throwOnError:true }),
              client.invalidateQueries({ queryKey:["project-directory"],
                predicate: query => query.queryKey[2] === projectId && (!fileRootPath || query.queryKey[1] === fileRootPath) }, { throwOnError:true }),
            ]);
          } catch (reason) { error = `文件已复制，列表刷新失败。请重试刷新。\n${getErrorMessage(reason)}`; }
        }
      } catch (reason) { error = getErrorMessage(reason); }
      finally { running = false; }

      const actionable = !!error || outcomes.some(needsConfirmation);
      const failed = outcomes.filter(item => item.status === "error").length;
      const warning = outcomes.some(item => item.status === "success" && item.result.cleanupWarning);
      const single = outcomes.length === 1 ? outcomes[0] : undefined;
      if (rechecking || !single || failed || warning || actionable) {
        update({ id, binding:owner, outcomes:[...outcomes], busy:false, error, retry:actionable ? retry : undefined });
      }
      const title = single?.releaseError ? "文件编辑会话待释放" : single?.status === "success"
        ? single.result.noChange ? `内容未变化，保留 v${single.result.versionNumber}` : `文件已复制 · v${single.result.versionNumber}`
        : single ? single.uncertain ? "拖入结果待确认" : "拖入文件失败"
        : `拖入结果 · 已完成 ${outcomes.length - failed} / ${outcomes.length}`;
      const detail = single?.releaseError ? getErrorMessage(single.releaseError) : single?.status === "error" ? getErrorMessage(single.error)
        : single?.status === "success" ? single.result.cleanupWarning : undefined;
      feedback.pushToast({tone: failed || warning || actionable ? "error" : "success", title,
        detail:error ?? (single ? [single.sourcePath, detail].filter(Boolean).join(" · ") : "可在文件区查看逐项结果。"),
        action:actionable ? {label:error && !outcomes.some(needsConfirmation) ? "重试刷新" : "重试确认", onClick:retry} : undefined});
    }
    await confirm(false);
  }
  return {
    batches, run, clear,
    retry: (id:string) => batches.find(report => report.id === id)?.retry?.(),
    lookupFailure: hasReports && !binding ? lookupFailure : "",
    retryLookup: () => setLookupAttempt(value => value + 1),
  };
}
