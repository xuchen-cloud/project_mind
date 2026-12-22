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
  const [notice, setNotice] = useState("");
  const [absent, setAbsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const token = useRef(0);
  async function read() {
    const current = ++token.current; setBusy(true); setError(""); setCopy(undefined); setConfirmed(false); setAbsent(false); setNotice("");
    try { const value = await fileWorkingApi.recoveryRead(binding, object); if (current === token.current) setCopy(value); }
    catch (reason) { if (current === token.current) {
      if (reason && typeof reason === "object" && "code" in reason && reason.code === "NOT_FOUND") setAbsent(true);
      else setError(getErrorMessage(reason));
    } }
    finally { if (current === token.current) setBusy(false); }
  }
  useEffect(() => { void read(); return () => { token.current++; }; }, []);
  async function archive() {
    if (!copy || !confirmed || busy) return;
    const current = ++token.current; setBusy(true); setError("");
    try {
      await fileWorkingApi.recoveryArchive(binding, { object, expectedRevision: copy.revision, expectedContentHash: copy.contentHash, expectedVersionNumber: copy.archivedVersionNumber });
      if (current !== token.current) return;
      setCopy(undefined); setConfirmed(false); setNotice("副本已保留在历史中，外部文件未覆盖。");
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
    {busy ? <p role="status">正在处理工作副本…</p> : null}
    {copy?.pendingArchive ? <><p>{copy.name} · 工作修订 {copy.revision}。外部文件将保留。</p>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />将已保存副本存入历史，不覆盖外部文件</label>
      <button type="button" disabled={!confirmed || busy} onClick={() => void archive()}>保留副本并重新核对</button></> : copy ? <p>没有待归档副本，可继续使用其他恢复操作。</p> : null}
    {error ? <div><p role="alert">{error}</p><button type="button" onClick={() => setError("")}>关闭副本提示</button></div> : null}
    <button type="button" disabled={busy} onClick={() => void read()}>重新读取副本</button>
  </section>;
}
