import type { AgentObjectRef, AgentWorkspaceBinding } from "../lib/agent-types";
import type { FileVersionMetadata } from "../lib/file-types";
import { desktopApi } from "./desktopApi";

export async function exportFileHistory(binding:AgentWorkspaceBinding, object:AgentObjectRef,
  version:FileVersionMetadata, destination:string) {
  if (!version.contentHash) throw new Error("此版本没有登记校验信息，无法导出。");
  return desktopApi.fileCommand<string>("file_history_export", { binding, input:{
    object, versionId:version.id, versionNumber:version.versionNumber,
    expectedContentHash:version.contentHash, destination,
  } });
}
