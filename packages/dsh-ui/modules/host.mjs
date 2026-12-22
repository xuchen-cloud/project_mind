import { createPluginAdmission } from "./admission.mjs";

export const tableId = "mind-dsh-trusted-table";
const changed = "mind-dsh-ui-permission";
const catalogMethod = "mind/ui-modules/catalog";

function tableRows(binding) {
  const calls = new Set();
  let result;
  for (const { type, event } of binding.eventSource.getSnapshot().entries) {
    if (type !== "event") continue;
    if (event.type === "tool/call" && event.data.name === "mind_table")
      calls.add(event.data.callId);
    if (
      event.type === "tool/result" &&
      calls.has(event.data.message.source.callId)
    )
      result = event.data.message.content.find(
        (item) => item.type === "text",
      )?.text;
  }
  if (!result)
    throw new Error("请先插入表格请求并手动发送，等工具返回后再查看。");
  const { rows } = JSON.parse(result);
  if (
    !Array.isArray(rows) ||
    rows.length > 10 ||
    rows.some(
      (row) =>
        typeof row?.name !== "string" ||
        row.name.length > 128 ||
        !Number.isFinite(row.value),
    )
  )
    throw new Error("表格结果格式无效");
  return rows.map(({ name, value }) => ({ name, value }));
}

export function createPanelController(ctx, { projectId, rpc }) {
  const listeners = new Set();
  let snapshot = { plugins: [], generation: 0 };
  let pending;
  function publish(next) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  async function call(method, args, signal) {
    const result = await rpc.call("/api", method, { args }, signal);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }
  function reset() {
    pending?.abort();
    publish({ generation: snapshot.generation + 1, plugins: [] });
  }
  async function refresh() {
    reset();
    pending = new AbortController();
    const { signal } = pending;
    try {
      const catalog = await call(catalogMethod, { request: {} }, signal);
      if (!signal.aborted)
        publish({ ...catalog, generation: snapshot.generation });
    } catch {
      if (!signal.aborted)
        publish({ ...snapshot, error: "无法读取插件清单，请重试。" });
    }
  }
  const key = (plugin) =>
    `mind:dsh:ui:1:${snapshot.profileId}:${projectId}:${plugin.id}`;
  const granted = (plugin) =>
    !plugin.reason &&
    snapshot.plugins.includes(plugin) &&
    localStorage.getItem(key(plugin)) === plugin.digest;
  function permission(plugin, allow) {
    if (!snapshot.plugins.includes(plugin) || plugin.reason)
      throw new Error("插件已变更，请重新打开。");
    if (allow) localStorage.setItem(key(plugin), plugin.digest);
    else localStorage.removeItem(key(plugin));
    window.dispatchEvent(new CustomEvent(changed, { detail: key(plugin) }));
  }
  function onChange(event) {
    const target = event.type === "storage" ? event.key : event.detail;
    if (!target || snapshot.plugins.some((plugin) => key(plugin) === target))
      publish({ ...snapshot });
  }
  function watch() {
    window.addEventListener(changed, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      window.removeEventListener(changed, onChange);
      window.removeEventListener("storage", onChange);
      reset();
    };
  }

  async function open(plugin, sessionId, signal, navigate) {
    const binding = ctx.sessions.binding(sessionId);
    const session = binding?.ctx;
    const scope = {
      workspaceId: snapshot.profileId,
      projectId,
      sessionId,
      generation: snapshot.generation,
    };
    const current = () =>
      !signal.aborted &&
      snapshot.generation === scope.generation &&
      session &&
      ctx.sessions.binding(sessionId)?.ctx === session &&
      granted(plugin)
        ? scope
        : null;
    const check = () => {
      if (!current()) throw new Error("插件授权或会话已失效");
    };
    check();
    const { id, digest } = plugin;
    const load = () =>
      call("mind/ui-modules/load", { request: { id, digest } }, signal);
    const { resources, packages, boot, facade } = await load();
    check();
    const scripts = Object.create(null);
    const inventory = new Map(resources.map((row) => [row.reference, row]));
    const admission = await createPluginAdmission({
      scope,
      getScope: current,
      packages,
      resources,
      navigate: () => navigate(tableRows(binding)),
      readResource(reference) {
        const { bodyBase64, mimeType } = inventory.get(reference);
        return {
          bytes: Uint8Array.from(atob(bodyBase64), (char) =>
            char.charCodeAt(0),
          ),
          mimeType,
        };
      },
      executeBundle(source, reference) {
        scripts[reference] = source;
      },
    });
    signal.addEventListener("abort", admission.revoke, { once: true });
    await Promise.all(
      resources.map((row) => admission.loadBundle(row.reference)),
    );
    check();
    return {
      payload: { type: "mind-ui-start", pluginId: id, boot, scripts, facade },
      async action(action, value, sync) {
        check();
        if (action === "insert") {
          if (typeof value !== "string" || !value.trim() || value.length > 4096)
            throw new Error("草稿内容无效");
          const { actions } = ctx.conversation.input.for(session);
          if (!actions.insertText(value, actions.captureInsertion()))
            throw new Error("输入框暂时不可用");
          return;
        }
        if (id !== tableId) throw new Error("未授权此操作");
        if (action === "query") return tableRows(binding);
        if (action === "openPage") return admission.openPage(value);
        if (
          action !== "configure" ||
          !Number.isInteger(value) ||
          value < 1 ||
          value > 10
        )
          throw new Error("操作或行数无效");
        const catalog = await call(catalogMethod, { request: {} }, signal);
        check();
        if (
          catalog.profileId !== scope.workspaceId ||
          !catalog.plugins.some(
            (p) => p.id === id && p.digest === digest && !p.reason,
          )
        )
          throw new Error("插件已变更，请重新打开。");
        await call(
          "settings/update",
          { ns: "mind-trusted-table", patch: { defaultRows: value } },
          signal,
        );
        check();
        const next = await load();
        check();
        sync(next.boot);
      },
    };
  }
  return {
    scopeLabel: projectId === null ? "当前工作区" : "当前项目",
    getSnapshot: () => snapshot,
    subscribe(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    watch,
    refresh,
    granted,
    permission,
    open,
  };
}
