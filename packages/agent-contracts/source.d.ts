/** Shared wire types for native agent source references. */
export type AgentScope = { kind: "workspace" } | { kind: "project"; projectId: number };
export interface AgentObjectRef {
  workspaceId: string;
  scope: AgentScope;
  kind: "project" | "quick_note" | "record" | "todo" | "file" | "transcript" | "session_summary" | "session_message";
  id: string;
}
export interface AgentSourceRef {
  object: AgentObjectRef;
  revision: string;
  fileVersion: number | null;
  recordVersion: number | null;
  blockId: string | null;
  locator:
    | { kind: "line"; start: number; end: number }
    | { kind: "paragraph"; start: number; end: number }
    | { kind: "page"; page: number; start: number; end: number }
    | { kind: "time"; startMs: number; endMs: number }
    | { kind: "messages"; sessionId: string; branchId: string; startMessageId: string; endMessageId: string }
    | null;
  title: string;
  excerpt: string;
}
