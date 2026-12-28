import { isProjectDocument } from "../../lib/project-document";
import { projectFileApi } from "../../services/projectFileApi";
import { directoryQueryRelativePath, matchesDirectoryQueryBinding } from "../../lib/project-directory-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ProjectSidebarDocumentItem } from "../layout/ProjectSidebar";
import { projectDirectoryApi } from "../../services/projectDirectoryApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { desktopApi } from "../../services/desktopApi";
import { queryKeys } from "../../lib/queryKeys";
import { getErrorMessage } from "../../lib/errors";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";

/** Navigation-only presence checks: never resolve, delete or close a File. */
export function useFileNavigationRefresh({ projectId, rootPath, workspaceRoot, enabled, documents }: {
  projectId: number | null; rootPath: string; workspaceRoot?: string; enabled: boolean;
  documents: ProjectSidebarDocumentItem[];
}) {
  documents = documents.filter(item => isProjectDocument(item.name));
  const client = useQueryClient();
  const scope = JSON.stringify([workspaceRoot, rootPath, projectId]);
  const generation = useRef(0);
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  const [presence, setPresence] = useState<{ scope: string; binding?: string; paths: Map<string, { present: boolean; missingParentHint?: string; health: ProjectSidebarDocumentItem["health"] }> }>({ scope, paths: new Map() });
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const [error, setError] = useState("");
  const [discoveryError, setDiscoveryError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const flight = useRef<Promise<void> | undefined>(undefined);
  const pending = useRef<Set<string> | null | undefined>(undefined);
  const observedBinding = useRef<{ scope: string; value: AgentWorkspaceBinding } | undefined>(undefined);
  const [boundWorkspace, setBoundWorkspace] = useState<typeof observedBinding.current>();
  const acceptBinding = (value: AgentWorkspaceBinding) => {
    const previous = observedBinding.current;
    const next = previous?.scope === scope && previous.value.workspaceId === value.workspaceId && previous.value.generation === value.generation
      ? previous : { scope, value };
    observedBinding.current = next;
    setBoundWorkspace(next);
    const bindingKey = JSON.stringify([value.workspaceId, value.generation]);
    setPresence(previous => previous.scope === scope && previous.binding === bindingKey
      ? previous : { scope, binding: bindingKey, paths: new Map() });
  };
  useLayoutEffect(() => {
    observedBinding.current = undefined;
    setBoundWorkspace(undefined);
    setPresence({ scope, paths: new Map() });
  }, [scope]);
  useLayoutEffect(() => {
    generation.current++;
    flight.current = undefined;
    pending.current = undefined;
    setError(""); setDiscoveryError("");
    setRefreshing(false);
    return () => { generation.current++; };
  }, [scope, enabled]);

  const refresh = (dirtyPaths?: string[] | null) => {
    if (!enabled) return Promise.resolve();
    if (dirtyPaths?.length === 0) return Promise.resolve();
    pending.current = pending.current === null || dirtyPaths == null ? null : new Set([...(pending.current ?? []), ...dirtyPaths]);
    if (flight.current) return flight.current;
    const epoch = generation.current;
    const current = () => epoch === generation.current;
    setRefreshing(true);
    setError("");
    const run = async () => {
      while (pending.current !== undefined && current()) {
        const dirty = pending.current;
        pending.current = undefined;
        setError("");
        try {
          const binding = workspaceRoot ? await recordDocumentApi.bindingGet(workspaceRoot) : undefined;
          if (!current()) return;
          if (binding) acceptBinding(binding);
          const bindingKey = binding ? JSON.stringify([binding.workspaceId, binding.generation]) : undefined;
          const prefix = ["project-directory", rootPath, projectId];
          const pageKey = projectId === null ? queryKeys.workspacePage : queryKeys.projectPage(projectId);
          const matchesBinding = (key: readonly unknown[]) => matchesDirectoryQueryBinding(key, workspaceRoot, binding);
          // Retain dirty handling in the tree's queue. Manual refresh reconciles
          // expanded queries below, after their ancestors establish membership.
          await Promise.allSettled([
            ...(dirty === null ? client.getQueryCache().findAll({ queryKey: prefix,
              predicate: query => matchesBinding(query.queryKey) }) : []),
            ...client.getQueryCache().findAll({ queryKey: pageKey }),
          ].filter(query => query.state.fetchStatus !== "idle").map(query => query.promise));
          if (!current()) return;
          await Promise.all([
            dirty === null ? client.invalidateQueries({ queryKey: prefix,
              predicate: query => matchesBinding(query.queryKey), refetchType: "none" }) : Promise.resolve(),
            client.invalidateQueries({ queryKey: pageKey }, { cancelRefetch: false, throwOnError: true }),
          ]);
          if (!current()) return;
          // Page/binding updates can mount another expanded observer during
          // the await above. Settle its older read before publishing our data.
          const expanded = dirty === null ? client.getQueryCache().findAll({ queryKey: prefix,
            predicate: query => matchesBinding(query.queryKey) && query.isActive() }) : [];
          await Promise.allSettled(expanded.filter(query => query.state.fetchStatus !== "idle").map(query => query.promise));
          if (!current()) return;
          const root = rootPath.replaceAll("\\", "/").replace(/\/$/, "") + "/";
          const checked = documentsRef.current.flatMap(item => {
            const path = item.managedPath.replaceAll("\\", "/");
            if (!path.startsWith(root)) return [];
            const relative = path.slice(root.length);
            const parent = relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : "";
            if (dirty !== null && ![...dirty].some(hint => hint === "" || hint === parent || parent.startsWith(`${hint}/`))) return [];
            return [{ id: item.id, relative, parent, health: item.health }];
          });
          // Read ancestors of registered Files and expanded branches. A failed
          // enumeration is never evidence that descendants have been deleted.
          const listings = new Map<string, Awaited<ReturnType<typeof projectDirectoryApi.list>>>();
          const childDirectories = new Set<string>();
          const childFiles = new Set<string>();
          const directories = new Set([""]);
          const addDirectory = (path: string) => {
            const parts = path ? path.split("/") : [];
            while (parts.length) { directories.add(parts.join("/")); parts.pop(); }
          };
          if (dirty === null) {
            for (const entry of checked) addDirectory(entry.parent);
          } else {
            for (const path of dirty) addDirectory(path);
            // A parent reappearing needs local verification only for descendants
            // previously hidden by a successful membership read.
            const previous = presenceRef.current;
            for (const entry of checked) {
              const known = previous.scope === scope && previous.binding === bindingKey
                ? previous.paths.get(`${entry.id}:${root}${entry.relative}`) : undefined;
              if (known?.missingParentHint !== undefined && dirty.has(known.missingParentHint)) {
                addDirectory(entry.parent);
              }
            }
          }
          for (const query of expanded) addDirectory(directoryQueryRelativePath(query.queryKey));
          for (const directory of [...directories].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))) {
            if (!current()) return;
            if (directory && !childDirectories.has(directory)) continue;
            const entries = await projectDirectoryApi.list(projectId, directory);
            if (!current()) return;
            listings.set(directory, entries);
            for (const entry of entries) {
              if (entry.kind === "directory") childDirectories.add(entry.relativePath);
              else if (entry.kind === "file") childFiles.add(entry.relativePath);
            }
          }
          if (binding && workspaceRoot) {
            const after = await recordDocumentApi.bindingGet(workspaceRoot);
            if (binding.workspaceId !== after.workspaceId || binding.generation !== after.generation) throw new Error("工作区已切换，请重试刷新。");
          }
          if (!current()) return;
          if (dirty === null) {
            // Dirty handling may start a query while the manual enumeration is
            // awaiting I/O. Cancellation retires its reply synchronously; publish
            // without yielding so that reply cannot overwrite this snapshot.
            void client.cancelQueries({ queryKey: prefix,
              predicate: query => matchesBinding(query.queryKey) && directories.has(directoryQueryRelativePath(query.queryKey)) });
            // Publish the same verified snapshot to flat presence and tree.
            // A skipped directory is absent by its parent's successful read;
            // its old query must not refetch ENOENT before React unmounts it.
            for (const query of client.getQueryCache().findAll({ queryKey: prefix,
              predicate: query => matchesBinding(query.queryKey) })) {
              const path = directoryQueryRelativePath(query.queryKey);
              if (directories.has(path)) client.setQueryData(query.queryKey, listings.get(path) ?? []);
            }
          }
          {
            const previous = presenceRef.current;
            const next = new Map(previous.scope === scope && previous.binding === bindingKey ? previous.paths : []);
            for (const { id, relative, parent, health } of checked) {
              const key = `${id}:${root}${relative}`;
              if (listings.has(parent)) {
                next.set(key, { health, present: childFiles.has(relative) });
                continue;
              }
              // Only a proven missing ancestor can hide an unread descendant.
              // Remember which listing could later prove its reappearance.
              let ancestor = "";
              for (const segment of parent.split("/")) {
                if (!listings.has(ancestor)) break;
                const child = ancestor ? `${ancestor}/${segment}` : segment;
                if (!childDirectories.has(child)) {
                  next.set(key, { health, present: false, missingParentHint: ancestor });
                  break;
                }
                ancestor = child;
              }
            }
            const snapshot = { scope, binding: bindingKey, paths: next };
            presenceRef.current = snapshot;
            setPresence(snapshot);
          }
        } catch (reason) {
          if (current()) setError(getErrorMessage(reason, "无法刷新文件列表"));
        }
      }
    };
    const promise = run().finally(() => {
      if (current()) { flight.current = undefined; setRefreshing(false); }
    });
    flight.current = promise;
    return promise;
  };
  const manualRefresh = async () => {
    if (!enabled) return;
    if (workspaceRoot && "__TAURI_INTERNALS__" in window) {
      const epoch = generation.current;
      try {
        const binding = await recordDocumentApi.bindingGet(workspaceRoot);
        if (epoch !== generation.current) return;
        await projectFileApi.rescan(binding, projectId);
        if (epoch !== generation.current) return;
      } catch (reason) { if (epoch === generation.current) setError(getErrorMessage(reason, "无法请求重新扫描")); return; }
    }
    await refresh();
  };
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!enabled || !workspaceRoot || !("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    const epoch = generation.current;
    const current = () => !disposed && generation.current === epoch;
    const early: { binding: AgentWorkspaceBinding; projectId: number | null; relativePaths?: string[] | null; discoveryError?: string | null }[] = [];
    let unlisten: (() => void) | undefined;
    const changed = (hint: typeof early[number]) => {
      if (!current() || hint.projectId !== projectId) return;
      const binding = observedBinding.current?.scope === scope ? observedBinding.current.value : undefined;
      if (!binding) { early.push(hint); return; }
      if (hint.binding.workspaceId !== binding.workspaceId || hint.binding.generation !== binding.generation) return;
      if (hint.discoveryError !== undefined) setDiscoveryError(hint.discoveryError ?? "");
      if (hint.relativePaths?.length !== 0) void refreshRef.current(hint.relativePaths);
    };
    void (async () => {
      unlisten = await desktopApi.listenEvent("mind:project-directory-dirty", changed);
      if (!current()) { unlisten(); return; }
      const previous = observedBinding.current;
      const binding = await recordDocumentApi.bindingGet(workspaceRoot);
      if (current()) {
        // Listener setup establishes event ownership only. It must not bypass
        // the discovery panel's pending/error state or activate hidden reads.
        if (observedBinding.current === previous) observedBinding.current = { scope, value: binding };
        for (const hint of early) changed(hint);
      }
    })().catch(reason => { if (current()) setError(getErrorMessage(reason, "无法监听文件变化")); });
    return () => { disposed = true; unlisten?.(); };
  }, [enabled, scope]);
  const visibleDocuments = documents.filter(item => {
    const known = presence.scope === scope ? presence.paths.get(`${item.id}:${item.managedPath.replaceAll("\\", "/")}`) : undefined;
    return known && known.health === item.health ? known.present : item.health !== "missing";
  });
  const recoveryDocuments = documents.flatMap(item => {
    const known = presence.scope === scope ? presence.paths.get(`${item.id}:${item.managedPath.replaceAll("\\", "/")}`) : undefined;
    if (known && known.health === item.health && !known.present) return [{ ...item, health: "missing" as const }];
    return item.health !== "normal" ? [item] : [];
  });
  return { refresh, manualRefresh, refreshing, error: error || discoveryError, dismissError: () => error ? setError("") : setDiscoveryError(""), visibleDocuments, recoveryDocuments, binding: boundWorkspace?.scope === scope ? boundWorkspace.value : undefined };
}
