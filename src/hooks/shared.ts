import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../lib/queryKeys";

export function refreshAll(queryClient: QueryClient, projectId?: number | null, options?: { throwOnError: boolean }) {
  const invalidate = (queryKey: readonly unknown[]) => options
    ? queryClient.invalidateQueries({ queryKey }, options)
    : queryClient.invalidateQueries({ queryKey });
  const invalidations = [
    invalidate(queryKeys.projects.all),
    invalidate(queryKeys.todoCollections.workspaceRail),
    invalidate(queryKeys.workspacePage),
  ];

  if (projectId != null) {
    invalidations.push(
      invalidate(queryKeys.projectPage(projectId)),
    );
  }

  return Promise.all(invalidations);
}
