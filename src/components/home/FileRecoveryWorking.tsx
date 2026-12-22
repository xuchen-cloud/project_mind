import { Button } from "../../ui/components";
import "./FileRecoveryWorking.css";
import { useEffect, useRef, useState } from "react";
import type { AgentObjectRef, AgentWorkspaceBinding } from "../../lib/agent-types";
import type { ProjectDirectoryFile } from "../../lib/file-types";
import { getErrorMessage } from "../../lib/errors";
import { fileWorkingApi, type FileWorkingRecovery } from "../../services/fileWorkingApi";
import { projectFileApi } from "../../services/projectFileApi";

type RecoveryProps = {
  binding: AgentWorkspaceBinding;
  object: AgentObjectRef;
  onRecovered: (file?: ProjectDirectoryFile) => void;
};
export function FileRecoveryWorking(props: RecoveryProps) {
  return <Working key={JSON.stringify([props.binding, props.object])} {...props} />;
}
function Working({ binding, object, onRecovered }: RecoveryProps) {
  const [copy, setCopy] = useState<FileWorkingRecovery>();
  const [comparison, setComparison] = useState<FileWorkingRecovery>();
  const [notice, setNotice] = useState("");
  const [absent, setAbsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const token = useRef(0);
  async function read() {
    const current = ++token.current; setBusy(true); setError(""); setCopy(undefined); setComparison(undefined); setConfirmed(false); setAbsent(false); setNotice("");
    try { const value = await fileWorkingApi.recoveryRead(binding, object); if (current === token.current) setCopy(value); }
    catch (reason) { if (current === token.current) {
      if (reason && typeof reason === "object" && "code" in reason && reason.code === "NOT_FOUND") setAbsent(true);
      else setError(getErrorMessage(reason));
    } }
    finally { if (current === token.current) setBusy(false); }
  }
  useEffect(() => { void read(); return () => { token.current++; }; }, []);
  async function compare() {
    const current = ++token.current; setBusy(true); setError(""); setComparison(undefined); setConfirmed(false);
    try { const value = await fileWorkingApi.recoveryCompare(binding, object); if (current === token.current) { setCopy(value); setComparison(value); } }
    catch (reason) { if (current === token.current) setError(getErrorMessage(reason)); }
    finally { if (current === token.current) setBusy(false); }
  }
  async function archive() {
    if (!copy || !confirmed || busy) return;
    const current = ++token.current; setBusy(true); setError("");
    try {
      await fileWorkingApi.recoveryArchive(binding, { object, expectedRevision: copy.revision, expectedContentHash: copy.contentHash, expectedVersionNumber: copy.archivedVersionNumber });
      if (current !== token.current) return;
      setCopy(undefined); setComparison(undefined); setConfirmed(false); setNotice("副本已保留在历史中，外部文件未覆盖。");
      let result: ProjectDirectoryFile | undefined;
      try {
        result = await projectFileApi.resolve(binding, object);
      } finally {
        // The archive committed even when reading the external file failed.
        // Retire the old restore baseline without a second concurrent resolve.
        if (current === token.current) onRecovered(result);
      }
      if (current !== token.current) return;
      if (result.state !== "ready") setNotice("副本已保留在历史中。原件仍需核对，未覆盖外部文件。");
    } catch (reason) { if (current === token.current) setError(getErrorMessage(reason)); }
    finally { if (current === token.current) setBusy(false); }
  }
  return <section aria-label="已保存副本恢复">
    <h4>已保存的工作副本</h4>
    {notice ? <p role="status">{notice}</p> : null}
    {absent ? <p>没有待归档副本，可继续使用其他恢复操作。</p> : null}
    {busy ? <p role="status">正在处理工作副本…<Button size="sm" variant="ghost" onClick={() => {
      token.current++; setBusy(false); setComparison(undefined); setConfirmed(false); setCopy(undefined);
      setNotice("已停止等待。已提交的操作可能完成，请重新读取副本确认状态。");
    }}>停止等待副本</Button></p> : null}
    {copy?.pendingArchive ? <Button disabled={busy} onClick={() => void compare()}>并排核对两份内容</Button> : null}
    {comparison ? <><Button disabled={busy} onClick={() => { setComparison(undefined); setConfirmed(false); }}>关闭内容核对</Button>
    <p>预览为读取时的内容。保留操作会将副本存入历史，再核对外部文件，不会合并或覆盖。</p><div className="file-recovery-working__comparison">
      {([ ["已保存的工作副本", comparison.savedPreview], ["当前外部文件", comparison.externalPreview] ] as const).map(([title, preview]) => <section key={title} aria-label={title}><h4>{title}</h4><p>{preview?.modifiedAtMs == null ? "修改时间不可用" : new Date(preview.modifiedAtMs).toLocaleString()}</p>{preview?.state === "text" ? <pre>{preview.text === "" ? "（空文件）" : preview.text}</pre> : <p>{preview?.state === "binary" ? "非文本内容，无法显示文本核对" : preview?.state === "too_large" ? "超过 256 KiB，无法预览" : preview?.state === "identity_changed" ? "文件身份已变化，请先确认原件身份" : "文件可能缺失或无法读取"}</p>}</section>)}
    </div></> : null}
    {copy?.pendingArchive ? <><p>{copy.name} · 工作修订 {copy.revision}。外部文件将保留。</p>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />将已保存副本存入历史，不覆盖外部文件</label>
      <Button disabled={!confirmed || busy} onClick={() => void archive()}>保留副本并重新核对</Button></> : copy ? <p>没有待归档副本，可继续使用其他恢复操作。</p> : null}
    {error ? <div><p role="alert">{error}</p><Button onClick={() => setError("")}>关闭副本提示</Button></div> : null}
    <Button disabled={busy} onClick={() => void read()}>重新读取副本</Button>
  </section>;
}
