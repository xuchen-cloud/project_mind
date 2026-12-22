import { expect, it, vi } from "vitest";
import { callAgentCommand } from "./agentApi";
import { fileWorkingApi } from "./fileWorkingApi";
vi.mock("./agentApi", () => ({ callAgentCommand: vi.fn() }));
it("reads and archives the exact pending working-copy baseline", async () => {
  const binding = { workspaceId: "w", generation: "g" };
  const object = { workspaceId: "w", kind: "file" as const, id: "4", scope: { kind: "workspace" as const } };
  await fileWorkingApi.recoveryRead(binding, object);
  expect(callAgentCommand).toHaveBeenLastCalledWith("file_working_recovery_read", expect.any(String), { input: { binding, requestId: expect.any(String), data: { object, metadataOnly: true } } });
  await fileWorkingApi.recoveryCompare(binding, object);
  expect(callAgentCommand).toHaveBeenLastCalledWith("file_working_recovery_read", expect.any(String), { input: { binding, requestId: expect.any(String), data: { object, metadataOnly: false, comparison: true } } });
  const data = { object, expectedRevision: 2, expectedContentHash: "h", expectedVersionNumber: 3 };
  await fileWorkingApi.recoveryArchive(binding, data);
  expect(callAgentCommand).toHaveBeenLastCalledWith("file_working_recovery_archive", expect.any(String), { input: { binding, requestId: expect.any(String), data } });
});
