import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentScopeSettings } from "../../lib/agent-types";
import { subscribeAgentSettings } from "../../lib/agent-workspace-settings";

const api = vi.hoisted(() => ({ statusGet: vi.fn(), settingsGet: vi.fn(), settingsUpdate: vi.fn(), aiSettingsGet: vi.fn(), openSettings: vi.fn() }));
vi.mock("../../services/agentApi", async original => ({ ...await original<typeof import("../../services/agentApi")>(), agentApi: api }));
vi.mock("../../services/projectMindApi", () => ({ projectMindApi: { aiSettingsGet: api.aiSettingsGet } }));
vi.mock("../../state/ui-store", () => ({ useUiStore: (selector: (state: { openSettings: typeof api.openSettings }) => unknown) => selector({ openSettings: api.openSettings }) }));
import { AgentSettingsPanel } from "./AgentSettingsPanel";

const binding = { workspaceId: "workspace", generation: "one" };
const settings: AgentScopeSettings = { scope: { kind: "workspace" }, enabled: false, revision: 0,
  goalRecordId: null, pinnedRefs: [], summaryPolicy: "on_success", overviewIntervalHours: 24,
  overviewLocalTime: "03:00", overviewTimezone: "UTC", executionMode: "review" };

beforeEach(() => {
  vi.clearAllMocks();
  api.statusGet.mockResolvedValue({ binding, runtimeAvailable: true, bridgeAvailable: false, capabilities: [] });
  api.settingsGet.mockResolvedValue(settings);
  api.settingsUpdate.mockImplementation(async (_binding, data) => ({ ...data.settings, revision: data.expectedRevision + 1 }));
  api.aiSettingsGet.mockResolvedValue({ profiles: [], bindings: [], aiSecretsUnlocked: true });
});
async function ready() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><AgentSettingsPanel open /></QueryClientProvider>);
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "启用资料自动整理" })).toBeEnabled());
  return view;
}

it("saves workspace controls with a revision baseline and publishes them to open conversations", async () => {
  const onSaved = vi.fn(); const stop = subscribeAgentSettings(onSaved);
  const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  const timezone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...resolvedOptions.call(this), timeZone: "Asia/Shanghai" };
  });
  try {
    await ready();
    expect(api.settingsGet).toHaveBeenCalledWith(binding, { kind: "workspace" });
    expect(screen.queryByRole("button", { name: "验证工具能力" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "启用资料自动整理" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(binding, { ...settings, enabled: true, overviewTimezone: "Asia/Shanghai", revision: 1 }));
    expect(api.settingsUpdate).toHaveBeenCalledWith(binding, { settings: { ...settings, enabled: true, overviewTimezone: "Asia/Shanghai" }, expectedRevision: 0 });
    await userEvent.click(screen.getByText("高级设置 · 命令行执行权限"));
    await userEvent.click(screen.getByRole("combobox", { name: "执行模式" }));
    await userEvent.click(screen.getByRole("option", { name: "仅讨论，不修改内容" }));
    await waitFor(() => expect(api.settingsUpdate).toHaveBeenLastCalledWith(binding, { settings: { ...settings, enabled: true, overviewTimezone: "Asia/Shanghai", executionMode: "read_only", revision: 1 }, expectedRevision: 1 }));
  } finally { stop(); timezone.mockRestore(); }
});

it("keeps a rejected settings change out of other conversations and retains the saved mode", async () => {
  api.settingsGet.mockResolvedValue({ ...settings, enabled: true, revision: 2 });
  api.settingsUpdate.mockRejectedValueOnce({ code: "REVISION_CONFLICT" });
  const onSaved = vi.fn(); const stop = subscribeAgentSettings(onSaved);
  try {
    await ready();
    await userEvent.click(screen.getByText("高级设置 · 命令行执行权限"));
    await userEvent.click(screen.getByRole("combobox", { name: "执行模式" }));
    await userEvent.click(screen.getByRole("option", { name: "允许直接修改" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("助手设置已变化");
    expect(screen.getByRole("combobox", { name: "执行模式" })).toHaveValue("review");
    expect(onSaved).not.toHaveBeenCalled();
  } finally { stop(); }
});

it("moves schedule persistence to workspace settings and keeps an existing UTC choice", async () => {
  api.settingsGet.mockResolvedValue({ ...settings, revision: 2 });
  await ready();
  await userEvent.click(screen.getByRole("combobox", { name: "维护频率" }));
    await userEvent.click(screen.getByRole("option", { name: "每 48 小时" }));
  await userEvent.click(screen.getByRole("button", { name: "保存时间" }));
  expect(api.settingsUpdate).toHaveBeenCalledWith(binding, { settings: { ...settings, revision: 2, overviewIntervalHours: 48 }, expectedRevision: 2 });
  expect(await screen.findByText("整理时间已保存")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "模型设置" }));
  expect(api.openSettings).toHaveBeenCalledWith("ai-models");
});

it("keeps a time draft separate from the immediate workspace switch", async () => {
  await ready();
  fireEvent.change(screen.getByLabelText("维护时刻"), { target: { value: "09:30" } });
  await userEvent.click(screen.getByRole("checkbox", { name: "启用资料自动整理" }));
  expect(await screen.findByText("已自动保存")).toBeInTheDocument();
  expect(api.settingsUpdate.mock.calls[0][1].settings.overviewLocalTime).toBe("03:00");
  expect(screen.getByLabelText("维护时刻")).toHaveValue("09:30");
  expect(screen.getByText("有未保存的更改")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "保存时间" }));
  await screen.findByText("整理时间已保存");
  expect(api.settingsUpdate.mock.calls[1][1]).toMatchObject({
    expectedRevision: 1, settings: { enabled: true, overviewLocalTime: "09:30" },
  });
});
