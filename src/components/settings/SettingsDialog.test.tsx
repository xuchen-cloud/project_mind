import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type { SettingsSection } from "../../state/ui-store";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { useUiStore } from "../../state/ui-store";
import { SettingsRouteBridge } from "./SettingsDialog";
import { SettingsDialog } from "./SettingsDialog";

const { mockCurrentVersion } = vi.hoisted(() => ({
  mockCurrentVersion: vi.fn(async () => "0.1.0"),
}));

vi.mock("../../services/appUpdater", () => ({
  tauriAppUpdater: {
    currentVersion: mockCurrentVersion,
    check: vi.fn(async () => null),
    install: vi.fn(),
  },
}));
vi.mock("./DshSettingsPanel", () => ({ DshSettingsPanel: ({ open }: { open: boolean }) => <p data-testid="dsh-settings-panel">{open ? "项目 DSH 设置" : "已关闭"}</p> }));

vi.mock("./SkillsPanel", () => ({ SkillsPanel: () => <p data-testid="skills-panel">统一 Skills 列表</p> }));

vi.mock("./RichTextStylePanel", () => ({ RichTextStylePanel: () => <h3>笔记排版</h3> }));
describe("SettingsDialog", () => {
  it("combines local width and note typography under one appearance entry", async () => {
    render(<SettingsDialog open activeSection="editor-appearance" onSectionChange={() => {}} onClose={() => {}} />);
    expect(await screen.findByText("笔记排版")).toBeVisible();
    expect(screen.queryByRole("button", {name:"富文本样式"})).toBeNull();
    const initial = useUiStore.getState().pageWidthMode;
    await userEvent.click(screen.getByRole("button",{name:"宽"}));
    expect(useUiStore.getState().pageWidthMode).toBe("wide");
    expect(screen.getByRole("button",{name:"宽"})).toHaveAttribute("aria-pressed","true");
    await userEvent.click(screen.getByRole("button",{name:initial==="adaptive"?"自适应":initial==="full"?"全宽":initial==="narrow"?"窄":"宽"}));
  });
  it("supports keyboard navigation and explains an empty search", async () => {
    const user = userEvent.setup();
    render(<SettingsDialog open activeSection="editor-appearance" onSectionChange={() => {}} onClose={() => {}} />);
    screen.getByRole("button", { name: "编辑器外观" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: "联系人" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByRole("button", { name: "应用更新" })).toHaveFocus();
    await user.type(screen.getByRole("searchbox", { name: "搜索设置" }), "不存在的设置");
    expect(screen.getByText("没有匹配的设置")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("page-width-settings-panel")).toBeInTheDocument();
  });
  it("filters settings by keywords and keeps the selected section explicit", async () => {
    render(<SettingsDialog open activeSection="editor-appearance" onSectionChange={() => {}} onClose={() => {}} />);
    expect(screen.getByRole("button", { name: "编辑器外观" })).toHaveAttribute("aria-current", "page");
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索设置" }), "模型");
    expect(screen.getByRole("button", { name: "AI 模型配置" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "联系人" })).not.toBeInTheDocument();
    await userEvent.clear(screen.getByRole("searchbox", { name: "搜索设置" }));
    expect(screen.getByRole("button", { name: "联系人" })).toBeInTheDocument();
  });
  it.each([["DSH 助手", "助手插件"], ["对话与插件", "助手插件"], ["外部连接", "外部应用授权"], ["工作区自动化", "资料自动整理"], ["Skills", "助手技能"], ["AI 技能", "编辑器快捷操作"], ["代理", "AI 模型配置"], ["工作区助手", "资料自动整理"]])("finds %s under %s", async (term, label) => {
    render(<SettingsDialog open activeSection="editor-appearance" onSectionChange={() => {}} onClose={() => {}} />);
    await userEvent.type(screen.getByRole("searchbox"), term);
    expect(screen.getByRole("button", {name:label})).toBeVisible();
  });
  it("opens the independent Skills section without unlocking AI secrets", async () => {
    function Harness() {
      const [section, setSection] = useState<SettingsSection>("editor-appearance");
      return <SettingsDialog open activeSection={section} onSectionChange={setSection} onClose={() => {}} />;
    }
    render(<Harness />);
    expect(screen.queryByTestId("skills-panel")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "助手技能", exact: true }));
    expect(await screen.findByTestId("skills-panel")).toBeInTheDocument();
  });
  it("routes /settings/skills to the Skills settings section", async () => {
    useUiStore.setState({ settingsOpen: false, settingsSection: "editor-appearance" });
    render(<MemoryRouter initialEntries={["/settings/skills"]}><Routes>
      <Route path="/settings/:section" element={<SettingsRouteBridge />} />
      <Route path="/projects" element={<p>Workspace route</p>} />
    </Routes></MemoryRouter>);
    expect(await screen.findByText("Workspace route")).toBeInTheDocument();
    expect(useUiStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: "skills" });
  });
  it("offers a separate DSH settings section", async () => {
    function Harness() {
      const [section, setSection] = useState<SettingsSection>("editor-appearance");
      return <SettingsDialog open activeSection={section} onSectionChange={setSection} onClose={() => {}} />;
    }
    render(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "助手插件", exact: true }));
    expect(await screen.findByTestId("dsh-settings-panel")).toHaveTextContent("项目 DSH 设置");
  });
  it("lets the user open the application update section", async () => {
    const user = userEvent.setup();

    function SettingsHarness() {
      const [section, setSection] = useState<SettingsSection>("editor-appearance");
      return (
        <SettingsDialog
          open
          activeSection={section}
          onSectionChange={setSection}

          onClose={() => undefined}
        />
      );
    }

    render(<SettingsHarness />);

    expect(screen.queryByRole("button", { name: /项目标签|Workspace 标签/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "应用更新" }));

    expect(await screen.findByTestId("update-settings-panel")).toBeInTheDocument();
    expect(await screen.findByText("当前版本 0.1.0")).toBeInTheDocument();
  });
});
