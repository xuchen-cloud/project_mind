import type { AgentWorkspaceBinding } from "../lib/agent-types";
import type { MoveSource, ReviewedFileMove } from "./fileMoveApi";
import type { ProjectDirectoryFile } from "../lib/file-types";
import { fileEditorApi } from "./fileEditorApi";
import { desktopApi } from "./desktopApi";
import { publishFileReplacedReceipt } from "../lib/content-owner-move-events";
import { releaseContentOwnerMove } from "../lib/project-content-lifecycle";
export type NativeFileDropTarget =
  | { kind:"internal"; operation: ReviewedFileMove }
  | { kind: "copy_to" | "directory"; owner: number | null; parentRelative: string; parentIdentity: string | null; name: string; sourceStamp: string }
  | { kind: "new"; owner: number | null; name: string }
  | { kind: "update"; documentId: number; projectId: number | null; managedPath: string; expectedVersionNumber: number; reviewedLocation?: { parentIdentity:string; fileStamp:string } };
export interface FileDropInput { sourcePath: string; target: NativeFileDropTarget; sourceStamp?: string; moveProof?: string; recheckParent?: string }
export interface FileDropResult { documentId: number; versionNumber: number; contentHash: string; noChange: boolean; oldSessionsClosed: boolean; cleanupWarning: string | null; recycleName?: string }
export type FileDropOutcome = { sourcePath: string; releaseError?: unknown; recheckParent?: string; destination?: string; moveRequested?: boolean; moveSource?: MoveSource } & (
  | { status: "moved"; versionNumber: number }
  | { status: "directory" }
  | { status: "success"; result: FileDropResult }
  | { status: "error"; error: unknown; uncertain: boolean }
);
export function recoverInterruptedDrops(binding: AgentWorkspaceBinding, owner: number | null) {
  return desktopApi.fileCommand<{
    external: Array<{intentId:string; sourcePath:string; result:FileDropResult}>;
    internal: Array<{requestId:string; sourcePath:string; destination:string; versionNumber:number; error:string|null; pending:boolean}>;
  }>(
    "file_drop_recover_interrupted", { binding, owner },
  );
}
function isUncertain(error: unknown) {
  if (error && typeof error === "object" && "details" in error && error.details &&
    typeof error.details === "object" && "movePending" in error.details && error.details.movePending) return true;
  return !(error && typeof error === "object" && "code" in error && typeof error.code === "string" && error.code !== "RUNTIME_INCOMPATIBLE");
}

/** Owns request and intent identity across uncertain IPC responses. Never handles source cleanup. */
export function createFileDropBatch(binding: AgentWorkspaceBinding, inputs: FileDropInput[]) {
  const frozenBinding = { ...binding };
  const entries = inputs.map(input => ({ input: { ...input, target: input.target.kind === "internal"
    ? { kind: "internal" as const, operation: { ...input.target.operation, object: { ...input.target.operation.object, scope: { ...input.target.operation.object.scope } } } }
    : { ...input.target } }, requestId: crypto.randomUUID(),
    intentId: undefined as string | undefined, releasePending: false, outcome: undefined as FileDropOutcome | undefined }));
  let flight: Promise<FileDropOutcome[]> | undefined;
  const parents = new Map<string, string>();
  const rootRequest = crypto.randomUUID();
  let pauseRequested = false;
  return {
    pause() { pauseRequested = true; },
    run(progress?: (completed: number) => void): Promise<FileDropOutcome[]> {
    if (flight) return flight;
    pauseRequested = false;
    flight = (async () => {
      const blocked = new Map<string, boolean>();
      let completed = 0;
      for (const entry of entries) {
        if (pauseRequested && !entry.outcome) break;
        const { sourcePath, target } = entry.input;
        const object = target.kind === "update" ? { workspaceId: frozenBinding.workspaceId, kind: "file" as const,
          id: String(target.documentId), scope: target.projectId === null ? { kind: "workspace" as const } : { kind: "project" as const, projectId: target.projectId } } : null;
        const terminal = entry.outcome && (entry.outcome.status !== "error" || !entry.outcome.uncertain);
        try {
          if (terminal) continue;
          if (target.kind === "internal") {
            const moved = await desktopApi.fileCommand<ProjectDirectoryFile>("file_move_reviewed", {
              binding:frozenBinding, requestId:entry.requestId, input:target.operation,
            });
            entry.outcome = { sourcePath, status:"moved", destination:moved.relativePath, versionNumber:moved.versionNumber };
            continue;
          }
          if (target.kind === "copy_to" || target.kind === "directory") {
            const { owner, parentRelative, name, sourceStamp } = target;
            if (blocked.has(parentRelative)) {
              entry.outcome = { sourcePath, status: "error", uncertain: blocked.get(parentRelative)!,
                error: new Error("上级目录未创建，请先处理上级目录。") };
              continue;
            }
            if (target.parentIdentity === "" && !parents.has("")) {
              try {
                parents.set("", await desktopApi.fileCommand<string>("file_drop_create_directory", {
                  binding: frozenBinding, requestId: rootRequest,
                  input: { owner, name: "", parentRelative: "", parentIdentity: "", sourcePath: "", sourceStamp: "" },
                }));
              } catch (error) {
                blocked.set("", isUncertain(error));
                throw error;
              }
            }
            const parentIdentity = target.parentIdentity || parents.get(parentRelative);
            if (!parentIdentity) throw { code: "INVALID_ARGUMENT", message: "请重新检查目标目录。" };
            target.parentIdentity = parentIdentity;
            if (target.kind === "directory") {
              const identity = await desktopApi.fileCommand<string>("file_drop_create_directory", {
                binding: frozenBinding, requestId: entry.requestId,
                input: { owner, parentRelative, parentIdentity, name, sourcePath, sourceStamp },
              });
              parents.set([parentRelative, name].filter(Boolean).join("/"), identity);
              entry.outcome = { sourcePath, status: "directory" };
              continue;
            }
          }
          const capture = async () => {
            if (object) { entry.releasePending = true; await fileEditorApi.flush(frozenBinding, object, entry.requestId); }
          };
          const commit = () => desktopApi.fileCommand<FileDropResult>("file_drop_commit", {
            binding: frozenBinding, requestId: entry.requestId, intentId: entry.intentId,
          });
          let result: FileDropResult;
          if (entry.intentId) {
            // A lost response may be a completed replacement. Confirm its receipt
            // before touching an editor that could already contain newer input.
            try { result = await commit(); }
            catch (error) {
              if (!object || !error || typeof error !== "object" || !("code" in error) || error.code !== "EDITOR_BUSY") throw error;
              await capture();
              result = await commit();
            }
          } else {
            // G14 seal spans capture, prepare and commit. Keep the displayed CAS.
            await capture();
            const prepared = await desktopApi.fileCommand<{ intentId: string }>("file_drop_prepare", {
              binding: frozenBinding, requestId: entry.requestId, sourceDisposition: entry.input.moveProof ? "move" : "copy", sourcePath, target,
              ...(entry.input.moveProof ? { moveProof:entry.input.moveProof } : {}),
              ...(entry.input.sourceStamp ? { sourceStamp: entry.input.sourceStamp } : {}),
            });
            entry.intentId = prepared.intentId;
            result = await commit();
          }
          entry.outcome = { sourcePath, status: "success", result };
          if (object) publishFileReplacedReceipt({ binding: frozenBinding, operationId: entry.requestId, object,
            versionNumber: result.versionNumber, contentHash: result.contentHash, noChange: result.noChange, oldSessionsClosed: result.oldSessionsClosed });
        } catch (error) {
          entry.outcome = { sourcePath, status: "error", error,
            uncertain: isUncertain(error) };
        } finally {
          const outcome = entry.outcome!;
          if (entry.input.moveProof) outcome.moveRequested = true;
          if (target.kind === "internal") {
            const {object,sourceRelative,expectedVersionNumber,targetRelative} = target.operation;
            outcome.moveSource = {documentId:Number(object.id),sourceRelative,expectedVersionNumber};
            outcome.destination = targetRelative;
          }
          if (target.kind === "update" && entry.input.moveProof) outcome.destination = target.managedPath;
          if (target.kind === "directory" || target.kind === "copy_to") {
            outcome.destination = [target.parentRelative, target.name].filter(Boolean).join("/");
            if (target.kind === "directory" && outcome.status === "error") blocked.set(outcome.destination, outcome.uncertain);
          }
          if (outcome.status === "error" && entry.input.recheckParent !== undefined && (!entry.input.recheckParent || !blocked.has(entry.input.recheckParent))) {
            outcome.recheckParent = entry.input.recheckParent;
          }
          progress?.(++completed);
          if (object) {
            try {
              if (entry.releasePending) {
                await fileEditorApi.release(frozenBinding, object, entry.requestId);
                entry.releasePending = false;
              }
              // A retry can confirm failure after the original release was acknowledged.
              if (entry.outcome?.status === "error" && !entry.outcome.uncertain) {
                releaseContentOwnerMove({ binding: frozenBinding, operationId: entry.requestId, source: object });
              }
              delete entry.outcome!.releaseError;
            } catch (releaseError) { entry.outcome!.releaseError = releaseError; }
          }
        }
      }
      return entries.flatMap(entry => entry.outcome ? [entry.outcome] : []);
    })().finally(() => { flight = undefined; });
    return flight;
  } };
}
