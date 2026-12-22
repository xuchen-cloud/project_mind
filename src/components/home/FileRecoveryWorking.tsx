import { Button } from "../../ui/components";
import "./FileRecoveryWorking.css";
import { useEffect, useRef, useState } from "react";
import type { AgentObjectRef, AgentWorkspaceBinding } from "../../lib/agent-types";
import type { ProjectDirectoryFile } from "../../lib/file-types";
import { fileRecoveryError } from "./fileRecoveryError";
import { fileWorkingApi, type FileWorkingRecovery } from "../../services/fileWorkingApi";
import { projectFileApi } from "../../services/projectFileApi";

type RecoveryProps = {
  inline?: boolean;
  missing?: boolean;
  onPendingChange?: (pending: boolean) => void;
  binding: AgentWorkspaceBinding;
  object: AgentObjectRef;
  onRecovered: (file?: ProjectDirectoryFile) => void;
};
export function FileRecoveryWorking(props: RecoveryProps) {
  return <Working key={JSON.stringify([props.binding, props.object])} {...props} />;
}
function Working({ binding, object, onRecovered, inline, missing, onPendingChange }: RecoveryProps) {
  const [copy, setCopy] = useState<FileWorkingRecovery>();
  const [comparison, setComparison] = useState<FileWorkingRecovery>();
  const [notice, setNotice] = useState("");
  const [absent, setAbsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const pendingCallback = useRef(onPendingChange);
  pendingCallback.current = onPendingChange;
  const token = useRef(0);
  async function read() {
    pendingCallback.current?.(true);
    const current = ++token.current;
    setBusy(true);
    setChecked(false);
    setError("");
    setCopy(undefined);
    setComparison(undefined);
    setAbsent(false);
    setNotice("");
    try {
      const value = await fileWorkingApi.recoveryRead(binding, object);
      if (current === token.current) {
        setCopy(value);
        setChecked(true);
        pendingCallback.current?.(value.pendingArchive);
      }
    } catch (reason) {
      if (current === token.current) {
        if (reason && typeof reason === "object" && "code" in reason && reason.code === "NOT_FOUND") {
          setAbsent(true);
          setChecked(true);
          pendingCallback.current?.(false);
        } else setError(fileRecoveryError(reason, "暂时无法读取已保存的内容，请重新检查。"));
      }
    } finally {
      if (current === token.current) setBusy(false);
    }
  }
  useEffect(() => {
    void read();
    return () => {
      token.current++;
    };
  }, []);
  async function compare() {
    const current = ++token.current;
    setBusy(true);
    setError("");
    setComparison(undefined);
    try {
      const value = await fileWorkingApi.recoveryCompare(binding, object);
      if (current === token.current) {
        setCopy(value);
        setComparison(value);
        pendingCallback.current?.(value.pendingArchive);
      }
    } catch (reason) {
      if (current === token.current) setError(fileRecoveryError(reason, "无法比较内容，请检查文件是否能打开。"));
    } finally {
      if (current === token.current) setBusy(false);
    }
  }
  async function archive() {
    if (!copy?.pendingArchive || busy) return;
    const current = ++token.current;
    setBusy(true);
    setError("");
    let archived = false;
    try {
      await fileWorkingApi.recoveryArchive(binding, {
        object,
        expectedRevision: copy.revision,
        expectedContentHash: copy.contentHash,
        expectedVersionNumber: copy.archivedVersionNumber,
      });
      if (current !== token.current) return;
      setCopy(undefined);
      setComparison(undefined);
      archived = true;
      setNotice(missing ? "已保存到历史版本。" : "两份内容都已保留。");
      let result: ProjectDirectoryFile | undefined;
      try {
        result = await projectFileApi.resolve(binding, object);
      } finally {
        // The archive committed even when reading the external file failed.
        // Retire the old restore baseline without a second concurrent resolve.
        if (current === token.current) {
          onRecovered(result);
          pendingCallback.current?.(false);
        }
      }
      if (current !== token.current) return;
      if (result.state !== "ready") setNotice("已保存到历史版本。请检查文件位置。");
    } catch (reason) {
      if (current === token.current)
        setError(
          fileRecoveryError(
            reason,
            archived ? "暂时无法读取原文件，请重新检查。" : "未能保存到历史版本，请重新检查后再试。",
          ),
        );
    } finally {
      if (current === token.current) setBusy(false);
    }
  }
  if (inline && checked && !busy && !error && !notice && !copy?.pendingArchive) return null;
  return (
    <section className="file-recovery-working" aria-label="已保存的内容">
      {copy?.pendingArchive ? (
        <>
          <h4>{missing ? "原文件找不到了，应用里还有一份保存的内容" : "这个文件有两份不同的内容"}</h4>
          <p>
            {missing
              ? "保存后，可以从历史版本找回这份内容。"
              : "保留两份后，继续使用磁盘上的文件，应用里的内容会存入历史版本。"}
          </p>
          <div className="file-recovery-working__actions">
            <Button variant="primary" disabled={busy} onClick={() => void archive()}>
              {missing ? "保存到历史版本" : "保留两份"}
            </Button>
            {!missing ? (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => (comparison ? setComparison(undefined) : void compare())}
              >
                {comparison ? "收起比较" : "比较内容"}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {!inline && (absent || (checked && !copy?.pendingArchive && !notice)) ? <p>没有需要找回的内容。</p> : null}
      {busy ? (
        <p role="status">
          正在读取…
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              token.current++;
              setBusy(false);
              setComparison(undefined);
              setCopy(undefined);
              setNotice("已停止等待。请重新检查，确认操作是否完成。");
            }}
          >
            停止等待
          </Button>
        </p>
      ) : null}
      {comparison ? (
        <div className="file-recovery-working__comparison">
          {(
            [
              ["应用内保存的内容", comparison.savedPreview],
              ["磁盘上的文件", comparison.externalPreview],
            ] as const
          ).map(([title, preview]) => (
            <section key={title} aria-label={title}>
              <h4>{title}</h4>
              <p>{preview?.modifiedAtMs == null ? "修改时间未知" : new Date(preview.modifiedAtMs).toLocaleString()}</p>
              {preview?.state === "text" ? (
                <pre>{preview.text === "" ? "（空文件）" : preview.text}</pre>
              ) : (
                <p>
                  {preview?.state === "binary"
                    ? "这种文件无法预览文字"
                    : preview?.state === "too_large"
                      ? "文件较大，暂时无法预览"
                      : preview?.state === "identity_changed"
                        ? "文件已被替换，请先检查文件位置"
                        : "文件可能已移走或暂时无法读取"}
                </p>
              )}
            </section>
          ))}
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {!busy && (error || !checked || notice || !inline) ? (
        <div className="file-recovery-working__actions">
          <Button size="sm" onClick={() => void read()}>
            重新检查
          </Button>
          {error ? (
            <Button size="sm" variant="ghost" onClick={() => setError("")}>
              关闭提示
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
