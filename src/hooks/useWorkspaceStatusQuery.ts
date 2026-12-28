import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "../lib/queryKeys";
import { projectMindApi } from "../services/projectMindApi";

export function useWorkspaceStatusQuery({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.workspaceStatus,
    queryFn: async ({ signal }) => {
      const status = await projectMindApi.workspaceStatusGet();
      signal.throwIfAborted();
      return status;
    },
    enabled,
  });
}
