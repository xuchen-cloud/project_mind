import type { AgentObjectRef, AgentWorkspaceBinding } from "../lib/agent-types";
import { desktopApi } from "./desktopApi";
import type { FileDropInput } from "./fileDropApi";

export interface MoveSource {
  documentId: number;
  sourceRelative: string;
  expectedVersionNumber: number;
}

export interface ReviewedFileMove {
  object: AgentObjectRef;
  generation: string;
  sourceRelative: string;
  targetRelative: string;
  sourceStamp: string;
  sourceParentIdentity: string;
  targetParentIdentity: string;
  expectedVersionNumber: number;
  expectedContentHash: string;
}

export interface MoveEntry {
  source: MoveSource;
  operation: ReviewedFileMove | null;
  renamed: boolean;
  problem: string | null;
}

export function inspectFileMoves(binding: AgentWorkspaceBinding, owner: number | null,
  parentRelative: string, sources: MoveSource[]) {
  return desktopApi.fileCommand<MoveEntry[]>("file_move_plan", { binding, owner, parentRelative, sources });
}

export function internalMoveInputs(entries: MoveEntry[], skipped: Set<number>): FileDropInput[] {
  return entries.flatMap(({ operation, source }, index): FileDropInput[] => {
    if (!operation || skipped.has(index)) return [];
    const slash = operation.targetRelative.lastIndexOf("/");
    return [{
      sourcePath: source.sourceRelative,
      target: { kind: "internal", operation },
      recheckParent: slash < 0 ? "" : operation.targetRelative.slice(0, slash),
    }];
  });
}
