import type { AgentWorkspaceBinding } from "../lib/agent-types";
import { desktopApi } from "./desktopApi";

export interface FileStorageReport {
  documentCount: number;
  versionCount: number;
  originalBytes: number;
  historyBytes: number;
  workingBytes: number;
  missingCount: number;
  unavailableCount: number;
  sharedCount: number;
  currentCount: number;
  importantCount: number;
  namedCount: number;
  referencedCount: number;
  recoveryCount: number;
  otherCount: number;
}

export const fileStorageApi = {
  preview: (binding: AgentWorkspaceBinding, owner: number | null) =>
    desktopApi.fileCommand<FileStorageReport>("file_storage_preview", { binding, owner }),
};
