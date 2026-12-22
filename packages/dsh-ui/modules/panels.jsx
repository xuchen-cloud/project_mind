import React, {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button, Modal } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { createPanelController, tableId } from "./host.mjs";
import css from "./panels.module.css";

function frameDocument(source) {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  // Only the compiled Cordis bootstrap needs eval. It installs a second,
  // stricter policy before the private port receives any plugin bytes.
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; script-src 'nonce-${nonce}' 'unsafe-eval'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>:root{color-scheme:light dark;font:menu}body{margin:0;overflow-wrap:anywhere}button,input{max-width:100%;font:inherit}</style>
    </head><body><script nonce="${nonce}">${source.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
}

function PanelFrame({ controller, plugin, sessionId, close }) {
  const target = useRef(null);
  const [status, setStatus] = useState("正在加载插件…");
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const { port1, port2 } = new MessageChannel();
    const frame = document.createElement("iframe");
    frame.title = plugin.id;
    frame.sandbox = "allow-scripts";
    frame.referrerPolicy = "no-referrer";
    let sent = false;
    const timeout = setTimeout(() => fail("插件启动超时"), 15000);
    function dispose() {
      clearTimeout(timeout);
      lifetime.abort();
      port1.postMessage({ type: "dispose" });
      port1.close();
      port2.close();
      frame.remove();
    }
    function fail(reason) {
      if (signal.aborted) return;
      dispose();
      setStatus("");
      setError(reason);
    }
    Promise.all([
      controller.open(plugin, sessionId, signal, setRows),
      import("virtual:mind-dsh-frame"),
    ])
      .then(([client, { default: source }]) => {
        if (signal.aborted) return;
        port1.onmessage = async ({ data }) => {
          if (signal.aborted || !data) return;
          if (data.type === "error")
            return fail(String(data.message).slice(0, 256));
          if (data.type === "close") return close();
          if (data.type === "ready") {
            clearTimeout(timeout);
            setStatus("");
          }
          if (data.type === "resize" && Number.isFinite(data.height))
            frame.style.height =
              Math.max(96, Math.min(data.height, 600)) + "px";
          if (data.type !== "action" || !Number.isSafeInteger(data.id)) return;
          const reply = { type: "result", id: data.id };
          try {
            const value = await client.action(data.action, data.value, (boot) =>
              port1.postMessage({ type: "sync", boot }),
            );
            if (signal.aborted) return;
            setStatus(
              data.action === "insert"
                ? "已插入草稿，关闭面板后可编辑或发送。"
                : "",
            );
            port1.postMessage({ ...reply, ok: true, value });
          } catch (error) {
            if (!signal.aborted)
              port1.postMessage({
                ...reply,
                ok: false,
                message: error.message,
              });
          }
        };
        frame.onload = () => {
          if (sent) return fail("插件页面已离开授权范围");
          sent = true;
          frame.contentWindow.postMessage(client.payload, "*", [port2]);
        };
        frame.srcdoc = frameDocument(source);
        target.current.append(frame);
      })
      .catch((error) => fail(error.message));
    return () => {
      if (!signal.aborted) dispose();
    };
  }, [controller, plugin, sessionId, close]);
  return (
    <>
      {status && <span role="status">{status}</span>}
      {error && <span role="alert">{error}</span>}
      <div ref={target} className={css.frame} />
      {rows && (
        <table>
          <caption>当前会话的最近一次表格结果</caption>
          <tbody>
            {rows.map(({ name, value }, index) => (
              <tr key={index}>
                <th scope="row">{name}</th>
                <td>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function Permission({ controller, plugin, children }) {
  const [error, setError] = useState("");
  function update(allow) {
    try {
      controller.permission(plugin, allow);
      setError("");
    } catch {
      setError("无法保存授权，请检查存储权限并重新打开面板。");
    }
  }
  return (
    <div className={css.stack}>
      <strong>
        {plugin.id} · {plugin.version}
      </strong>
      {plugin.reason ? (
        <span role="alert">当前插件包不支持隔离面板，或资源读取失败。</span>
      ) : controller.granted(plugin) ? (
        <>
          {children}
          <Button size="sm" variant="outline" onClick={() => update(false)}>
            撤销界面授权
          </Button>
        </>
      ) : (
        <>
          <span>
            允许此版本在{controller.scopeLabel}
            显示界面，并向当前会话插入草稿。发送仍需你确认。
            {plugin.id === tableId &&
              "还可读取本会话最近的表格工具结果，并修改插件默认行数。"}
          </span>
          <small>
            此授权仅控制界面。安装插件时，其服务端代码可能已经运行。
          </small>
          <code>SHA-256 {plugin.digest}</code>
          <Button variant="primary" onClick={() => update(true)}>
            授权并打开
          </Button>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

function PluginDetail({ controller, id }) {
  const catalog = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const plugin = catalog.plugins.find((item) => item.id === id);
  if (!plugin) return null;
  if (plugin.reason || controller.granted(plugin))
    return <Permission controller={controller} plugin={plugin} />;
  return <span>在会话输入栏打开「插件面板」以授权此版本。</span>;
}

export function PluginPanels({ controller, sessionId }) {
  const catalog = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const [selection, select] = useState(null);
  const close = React.useCallback(() => select(null), []);
  const plugin = selection?.plugin;
  if (!catalog.plugins.length && !catalog.error) return null;
  return (
    <>
      <Button size="sm" variant="toolbar" onClick={() => select({})}>
        插件面板
      </Button>
      <Modal
        open={!!selection}
        title="插件面板"
        closeLabel="关闭插件面板"
        onClose={close}
      >
        {catalog.error ? (
          <div role="alert">
            {catalog.error}
            <Button onClick={controller.refresh}>重试</Button>
          </div>
        ) : plugin && catalog.plugins.includes(plugin) ? (
          <Permission controller={controller} plugin={plugin}>
            <PanelFrame
              controller={controller}
              plugin={plugin}
              sessionId={sessionId}
              close={close}
            />
          </Permission>
        ) : (
          <div className={css.stack}>
            {catalog.plugins.map((item) => (
              <Button
                key={item.id}
                variant="outline"
                onClick={() => select({ plugin: item })}
              >
                {item.id} · {item.version}
              </Button>
            ))}
          </div>
        )}
      </Modal>
    </>
  );
}

export function installUiPanels(ctx, options) {
  const controller = createPanelController(ctx, options);
  ctx.remoteAccess.whenAccess("pluginManager/listBundles", function* () {
    yield controller.watch();
    void controller.refresh();
    yield ctx.remote.$on("plugin-manager/changed", controller.refresh);
    yield ctx.on("connection/reset", controller.refresh);
    yield ctx.slots.inject("conversation.input.right", () =>
      ctx.slots.register(
        {
          name: "conversation.input.right",
          id: "mind-plugin-panels",
          inject: (sessionId) => ({ sessionId }),
        },
        ({ sessionId }) => (
          <PluginPanels
            key={sessionId}
            sessionId={sessionId}
            controller={controller}
          />
        ),
      ),
    );
    yield ctx.slots.inject("plugins.detail.section", () =>
      ctx.slots.register(
        {
          name: "plugins.detail.section",
          id: "mind-panel-permission",
        },
        ({ subject }) =>
          subject.kind === "bundle" ? (
            <PluginDetail controller={controller} id={subject.pkg.name} />
          ) : null,
      ),
    );
  });
}
