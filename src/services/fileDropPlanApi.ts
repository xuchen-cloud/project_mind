import type { AgentWorkspaceBinding } from "../lib/agent-types";
import { desktopApi } from "./desktopApi";
import type { FileDropInput, NativeFileDropTarget } from "./fileDropApi";

export type DropChoices = Record<number, "keep" | "skip" | "update">;
export interface FileDropPlan {
  parentIdentity: string;
  entries: Array<{
    sourcePath: string;
    relativePath: string;
    directory: boolean;
    canMove?: boolean;
    moveProof?: string | null;
    sourceStamp: string;
    size: number;
    modifiedMs: number | null;
    problem: string | null;
    noDocuments?: boolean;
    conflict: null | {
      suggestedName: string;
      reason: string;
      size: number | null;
      modifiedMs: number | null;
      update: Extract<NativeFileDropTarget, { kind: "update" }> | null;
    };
  }>;
}

export function inspectFileDrop(binding: AgentWorkspaceBinding, owner: number | null, parentRelative: string, paths: string[], reviewMove = false) {
  return desktopApi.fileCommand<FileDropPlan>("file_drop_plan", { binding, owner, parentRelative, paths, reviewMove });
}

// The host emits each tree in preorder. Use the current root by index, since
// two unrelated sources can have exactly the same relative paths.
export function fileDropInputs(plan: FileDropPlan, choices: DropChoices, owner: number | null, parent: string, move = false): FileDropInput[] {
  const inputs: FileDropInput[] = [];
  let rootName = "";
  let skippedTree = "";
  plan.entries.forEach((item, index) => {
    const parts = item.relativePath.split("/");
    const top = parts.length === 1;
    if (top) {
      rootName = item.conflict?.suggestedName ?? parts[0];
      skippedTree = "";
    }
    if (skippedTree && item.relativePath.startsWith(skippedTree + "/")) return;
    if (choices[index] === "skip" || item.problem) {
      if (item.directory) skippedTree = item.relativePath;
      return;
    }
    const { sourcePath, sourceStamp } = item;
    const moveProof = move && top && !item.directory && item.canMove ? item.moveProof ?? undefined : undefined;
    if (choices[index] === "update" && item.conflict?.update) {
      inputs.push({ sourcePath, moveProof, sourceStamp, target: item.conflict.update, recheckParent: parent });
      return;
    }
    parts[0] = rootName;
    const name = parts.pop()!;
    const parentRelative = [parent, ...parts].filter(Boolean).join("/");
    inputs.push({ sourcePath, moveProof, recheckParent: parentRelative, target: {
      kind: item.directory ? "directory" : "copy_to", owner, parentRelative, name,
      parentIdentity: top ? plan.parentIdentity : null, sourceStamp,
    } });
  });
  return inputs;
}
