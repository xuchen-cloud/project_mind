import { useEffect, useState } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { getErrorMessage } from "../../lib/errors";
import { notifyProjectFilesChanged, useProjectFileNavigation } from "../../lib/project-file-navigation";
import { queryKeys } from "../../lib/queryKeys";
import { createFileDropBatch, recoverInterruptedDrops, type FileDropInput, type FileDropOutcome } from "../../services/fileDropApi";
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
  const [recoveryFailure, setRecoveryFailure] = useState("");
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const workspaceId = navigationBinding?.workspaceId, generation = navigationBinding?.generation;
  useEffect(() => {
    setRecoveryFailure("");
    if (!workspaceRoot || !workspaceId || !generation) return;
    const owner = { workspaceId, generation };
    let disposed = false;
    // Write to the original scope's receipt cache even if the user switched
    // views while the host returned an interrupted quarantine to its source.
    void recoverInterruptedDrops(owner,projectId).then(({external,internal}) => {
      if (!external.length && !internal.length) return;
      const recovered: Report[] = [
        ...external.map(({intentId,sourcePath,result}):Report => ({
          id:intentId,binding:owner,action:"移入",busy:false,
          outcomes:[{status:"success",moveRequested:true,sourcePath,result}],
        })),
        ...internal.map(({requestId,sourcePath,destination,versionNumber,error,pending}):Report => ({
          id:requestId,binding:owner,action:"移动",busy:false,
          outcomes:[error ? {status:"error",sourcePath,destination,error,uncertain:pending}
            : {status:"moved",sourcePath,destination,versionNumber}],
        })),
      ];
      const ids = new Set(recovered.map(item=>item.id));
      client.setQueryData<Report[]>(["file-drop-results", workspaceRoot, fileRootPath, projectId], (previous = []) => [
        ...recovered, ...previous.filter(item=>!ids.has(item.id)),
      ]);
      if (!disposed) {
        if (internal.length) notifyProjectFilesChanged(projectId,workspaceRoot);
        useFeedbackStore.getState().pushToast({tone:"info",title:"已核对中断的文件操作，请查看拖入结果。"});
      }
    }).catch(reason => { if (!disposed) setRecoveryFailure(getErrorMessage(reason)); });
    return () => { disposed = true; };
  },[client,workspaceRoot,fileRootPath,projectId,workspaceId,generation,recoveryAttempt]);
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
    const action = inputs.some(input => input.target.kind === "internal") ? "移动"
      : inputs.some(input => input.moveProof) ? "移入" : "复制";
    const id = crypto.randomUUID();
    let running = false;
    let outcomes: FileDropOutcome[] = [];
    const retry = () => { void confirm(true); };
    function update(report: Report) {
      report.action = action;
      client.setQueryData<Report[]>(key, (prev = []) => {
        // Keep unresolved batches independently. A successful drop must not
        // evict a previous request whose receipt or editor release is pending.
        const existing = prev.findIndex(item => item.id === id);
        if (existing !== -1) return prev.map(item => item.id === id ? report : item);
        return [report, ...prev.filter(item => item.busy || item.retry || item.outcomes.some(outcome =>
          outcome.status === "error" || (outcome.status === "success" && outcome.result.cleanupWarning)))];
      });
    }
    async function confirm(rechecking: boolean) {
      if (running) return;
      running = true;
      const feedback = useFeedbackStore.getState();
      let error: string | undefined;
      const resuming = rechecking && outcomes.length < inputs.length;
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
        const showProgress = (!rechecking || resuming) && (inputs.length > 1 || inputs[0]?.target.kind === "directory");
        let pausing = false;
        const progress = (completed: number) => {
          const pause = () => { pausing = true; batch.pause(); progress(completed); };
          update({ id, binding:owner, outcomes:[], busy:true, progress:{completed,total:inputs.length},
            pause: completed + 1 < inputs.length && !pausing ? pause : undefined, pausing });
        };
        if (showProgress) progress(outcomes.length);
        outcomes = await batch.run(showProgress ? progress : undefined);
        if (!rechecking && !isCurrent()) {
          // The original view has gone away. Preserve its receipt under its
          // own binding without refreshing or interrupting the new owner.
          update({ id, binding:owner, outcomes:[...outcomes], busy:false,
            remaining:inputs.length - outcomes.length,
            retry:outcomes.length < inputs.length || outcomes.some(needsConfirmation) ? retry : undefined });
          return;
        }
        if (outcomes.some(item => item.status !== "error")) {
          if (!rechecking && (outcomes.length > 1 || outcomes.some(needsConfirmation))) {
            update({ id, binding:owner, outcomes:[...outcomes], busy:true });
          }
          const navigation = useProjectFileNavigation.getState();
          const preview = navigation.request;
          if (preview?.workspaceRoot === root && preview.projectId === projectId && !preview.sourceRef) {
            const moved = outcomes.find(item=>item.status === "moved" && item.sourcePath===preview.path);
            if (moved?.destination) navigation.open({...preview,path:moved.destination});
          }
          notifyProjectFilesChanged(projectId, root);
          try {
            await Promise.all([
              client.invalidateQueries({ queryKey: projectId === null ? queryKeys.workspacePage : queryKeys.projectPage(projectId) }, { throwOnError:true }),
              client.invalidateQueries({ queryKey:["project-directory"],
                predicate: query => query.queryKey[2] === projectId && (!fileRootPath || query.queryKey[1] === fileRootPath) }, { throwOnError:true }),
            ]);
          } catch (reason) { error = `文件已${action}，列表刷新失败。请重试刷新。\n${getErrorMessage(reason)}`; }
        }
      } catch (reason) { error = getErrorMessage(reason); }
      finally { running = false; }

      const remaining = inputs.length - outcomes.length;
      const actionable = remaining > 0 || !!error || outcomes.some(needsConfirmation);
      const failed = outcomes.filter(item => item.status === "error").length;
      const warning = outcomes.some(item => item.status === "success" && item.result.cleanupWarning);
      const single = outcomes.length === 1 ? outcomes[0] : undefined;
      if (action !== "复制" || rechecking || !single || single.status === "directory" || failed || warning || actionable) {
        update({ id, binding:owner, outcomes:[...outcomes], busy:false, remaining, error, retry:actionable ? retry : undefined });
      }
      const title = remaining ? `已暂停${action} · 剩余 ${remaining} 项` : single?.releaseError ? "文件编辑会话待释放" : single?.status === "moved" ? `已移动 · 保留 v${single.versionNumber}` : single?.status === "success"
        ? single.result.noChange ? `内容未变化，保留 v${single.result.versionNumber}` : single.moveRequested && single.result.cleanupWarning ? "目标已保存，请核对原件" : `文件已${action} · v${single.result.versionNumber}`
        : single?.status === "directory" ? "目录已复制"
        : single ? single.uncertain ? "拖入结果待确认" : `${action}文件失败`
        : `拖入结果 · 已完成 ${outcomes.length - failed} / ${outcomes.length}`;
      const detail = single?.releaseError ? getErrorMessage(single.releaseError) : single?.status === "error" ? getErrorMessage(single.error)
        : single?.status === "success" ? single.result.cleanupWarning : single?.destination;
      feedback.pushToast({tone: failed || warning || error || outcomes.some(needsConfirmation) ? "error" : remaining ? "info" : "success", title,
        detail:error ?? (single ? [single.sourcePath, detail].filter(Boolean).join(" · ") : "可在文件区查看逐项结果。"),
        action:actionable ? {label:remaining ? `继续${action}` : error && !outcomes.some(needsConfirmation) ? "重试刷新" : "重试确认", onClick:retry} : undefined});
    }
    await confirm(false);
  }
  function discard(id:string) {
    client.setQueryData<Report[]>(key, prev => prev?.filter(item =>
      item.id !== id || item.busy || !item.remaining || item.outcomes.some(needsConfirmation) || item.error));
  }
  return {
    batches, run, clear, discard, recoveryFailure,
    retryRecovery: () => setRecoveryAttempt(value => value + 1),
    dismissRecovery: () => setRecoveryFailure(""),
    retry: (id:string) => {
      const report=batches.find(item=>item.id===id);
      if (report?.retry) report.retry();
      else if (report?.outcomes.some(needsConfirmation)) setRecoveryAttempt(value=>value+1);
    },
    lookupFailure: hasReports && !binding ? lookupFailure : "",
    retryLookup: () => setLookupAttempt(value => value + 1),
  };
}
