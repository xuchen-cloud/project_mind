import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function choose(trigger: HTMLElement, name: string) {
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("option", { name }));
}

const buildMode = vi.hoisted(() => ({ debug: true }));
vi.mock("../../lib/build-mode", () => ({ get isDebugBuild() { return buildMode.debug; } }));

import type { AiSettingsSnapshot } from "../../lib/types";

const {
  mockAiProviderModels,
  mockAiProviderSave,
  mockAiSettingsGet,
  mockAiBindingUpsert,
  mockAiExecutionSettingsUpsert,
  mockAiNetworkSettingsUpsert,
  mockAiProfileUpsert,
  mockAiProfileDelete,
  mockAiProfileTest,
  mockAiEditorSkillUpsert,
  mockAiEditorSkillDelete,
  mockAiEditorSkillReorder,
  mockEnqueueAndWait,
  mockUseAiJobTarget,
  mockSetStatus,
  mockPushToast,
} = vi.hoisted(() => ({
  mockAiProviderModels: vi.fn(),
  mockAiProviderSave: vi.fn(),
  mockAiSettingsGet: vi.fn(),
  mockAiBindingUpsert: vi.fn(),
  mockAiExecutionSettingsUpsert: vi.fn(),
  mockAiNetworkSettingsUpsert: vi.fn(),
  mockAiProfileUpsert: vi.fn(),
  mockAiProfileDelete: vi.fn(),
  mockAiProfileTest: vi.fn(),
  mockAiEditorSkillUpsert: vi.fn(),
  mockAiEditorSkillDelete: vi.fn(),
  mockAiEditorSkillReorder: vi.fn(),
  mockEnqueueAndWait: vi.fn(),
  mockUseAiJobTarget: vi.fn(),
  mockSetStatus: vi.fn(),
  mockPushToast: vi.fn(),
}));

vi.mock("../../services/projectMindApi", () => ({
  projectMindApi: {
    aiProviderModels: mockAiProviderModels,
    aiProviderSave: mockAiProviderSave,
    aiSettingsGet: mockAiSettingsGet,
    aiBindingUpsert: mockAiBindingUpsert,
    aiExecutionSettingsUpsert: mockAiExecutionSettingsUpsert,
    aiNetworkSettingsUpsert: mockAiNetworkSettingsUpsert,
    aiProfileUpsert: mockAiProfileUpsert,
    aiProfileDelete: mockAiProfileDelete,
    aiProfileTest: mockAiProfileTest,
    aiEditorSkillUpsert: mockAiEditorSkillUpsert,
    aiEditorSkillDelete: mockAiEditorSkillDelete,
    aiEditorSkillReorder: mockAiEditorSkillReorder,
  },
}));

vi.mock("../../lib/aiJobs", () => ({
  aiProfileTestJobTargetKey: vi.fn(() => "profile-test:draft"),
  enqueueAndWait: mockEnqueueAndWait,
  isAiJobActive: vi.fn(() => false),
  profileTestJobInput: vi.fn((input) => ({
    kind: "profile_test",
    targetKey: "profile-test:draft",
    input,
  })),
  readProfileTestJobResult: vi.fn((job) => job.result.testResult),
  resetAiJobSync: vi.fn(),
  useAiJobTarget: mockUseAiJobTarget,
}));

vi.mock("../../state/feedback-store", () => ({
  useFeedbackStore: () => ({
    setStatus: mockSetStatus,
    pushToast: mockPushToast,
  }),
}));

import { AiSettingsPanel } from "./AiSettingsPanel";

let aiSettingsSnapshot: AiSettingsSnapshot;

describe("AiSettingsPanel", () => {
  afterEach(() => { buildMode.debug = true; vi.useRealTimers(); vi.unstubAllEnvs(); });

  beforeEach(() => {
    mockAiProviderModels.mockReset();
    mockAiProviderSave.mockReset();
    mockAiSettingsGet.mockReset();
    mockAiBindingUpsert.mockReset();
    mockAiExecutionSettingsUpsert.mockReset();
    mockAiNetworkSettingsUpsert.mockReset();
    mockAiProfileUpsert.mockReset();
    mockAiProfileDelete.mockReset();
    mockAiProfileTest.mockReset();
    mockAiEditorSkillUpsert.mockReset();
    mockAiEditorSkillDelete.mockReset();
    mockAiEditorSkillReorder.mockReset();
    mockEnqueueAndWait.mockReset();
    mockUseAiJobTarget.mockReset();
    mockSetStatus.mockReset();
    mockPushToast.mockReset();
    mockEnqueueAndWait.mockImplementation(async (input) => ({
      status: "succeeded",
      result: {
        kind: "profile_test",
        testResult: {
          success: true,
          message: "连接成功，可用于文本能力",
          latencyMs: 12,
          resolvedModel: input.input.defaultModel,
        },
      },
    }));
    mockUseAiJobTarget.mockReturnValue(null);

    aiSettingsSnapshot = {
      profiles: [
        {
          id: 1,
          name: "OpenAI Prod",
          providerFamily: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
          apiKeyLast4: "1234",
          hasStoredKey: true,
          defaultModel: "gpt-5.4-mini",
          supportsText: true,
          supportsImage: true,
          supportsFile: false,
          enabled: true,
          createdAt: "",
          updatedAt: "",
        },
        {
          id: 2,
          name: "Gemini",
          providerFamily: "gemini_compatible",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          apiKeyLast4: "5678",
          hasStoredKey: true,
          defaultModel: "gemini-2.5-flash",
          supportsText: true,
          supportsImage: true,
          supportsFile: false,
          enabled: true,
          createdAt: "",
          updatedAt: "",
        },
      ],
      bindings: [
        {
          capability: "default",
          useDefault: false,
          profileId: 1,
          model: "gpt-5.4-mini",
          updatedAt: "",
        },
        {
          capability: "image_default",
          useDefault: false,
          profileId: null,
          model: null,
          updatedAt: "",
        },
      ],
      hasUsableDefault: true,
      hasUsableImageDefault: false,
      securityMode: "workspace_password_encrypted",
      aiSecretsUnlocked: true,
      execution: {
        maxConcurrency: 1,
      },
      network: { mode: "system", proxyUrl: null, username: null, hasStoredPassword: false },
      editorSkills: [],
    };

    mockAiSettingsGet.mockImplementation(async () => aiSettingsSnapshot);
    mockAiProfileUpsert.mockImplementation(async (input) => {
      const nextProfile = {
        id: 3,
        name: input.name,
        providerFamily: input.providerFamily,
        baseUrl: input.baseUrl,
        apiKeyLast4: input.apiKey ? input.apiKey.slice(-4) : "",
        hasStoredKey: Boolean(input.apiKey),
        defaultModel: input.defaultModel,
        supportsText: input.supportsText,
        supportsImage: input.supportsImage,
        supportsFile: input.supportsFile,
        enabled: input.enabled,
        createdAt: "",
        updatedAt: "",
      };
      aiSettingsSnapshot = {
        ...aiSettingsSnapshot,
        profiles: [...aiSettingsSnapshot.profiles, nextProfile],
      };
      return nextProfile;
    });
    mockAiBindingUpsert.mockImplementation(async (input) => {
      const nextBinding = {
        capability: input.capability,
        useDefault: input.useDefault,
        profileId: input.profileId ?? null,
        model: input.model ?? null,
        updatedAt: "",
      };
      aiSettingsSnapshot = {
        ...aiSettingsSnapshot,
        bindings: aiSettingsSnapshot.bindings.map((binding) =>
          binding.capability === input.capability ? nextBinding : binding,
        ),
      };
      return nextBinding;
    });
    mockAiEditorSkillUpsert.mockImplementation(async (input) => {
      const nextSkill = {
        id: input.id ?? `skill-${aiSettingsSnapshot.editorSkills.length + 1}`,
        name: input.name,
        icon: input.icon || null,
        description: input.description || null,
        prompt: input.prompt,
        resultMode: input.resultMode,
        showInTextMenu: input.showInTextMenu,
        showInImageMenu: input.showInImageMenu,
        profileId: input.profileId ?? null,
        sortOrder: input.sortOrder ?? aiSettingsSnapshot.editorSkills.length + 1,
        enabled: input.enabled,
        createdAt: "",
        updatedAt: "",
      };
      aiSettingsSnapshot = {
        ...aiSettingsSnapshot,
        editorSkills: input.id
          ? aiSettingsSnapshot.editorSkills.map((skill) =>
              skill.id === input.id ? nextSkill : skill,
            )
          : [...aiSettingsSnapshot.editorSkills, nextSkill],
      };
      return nextSkill;
    });
    mockAiEditorSkillDelete.mockImplementation(async ({ skillId }) => {
      aiSettingsSnapshot = {
        ...aiSettingsSnapshot,
        editorSkills: aiSettingsSnapshot.editorSkills.filter(
          (skill) => skill.id !== skillId,
        ),
      };
      return aiSettingsSnapshot.editorSkills;
    });
    mockAiEditorSkillReorder.mockImplementation(async ({ skillIds }) => {
      aiSettingsSnapshot = {
        ...aiSettingsSnapshot,
        editorSkills: skillIds
          .map((skillId, index) => {
            const skill = aiSettingsSnapshot.editorSkills.find((item) => item.id === skillId);
            return skill ? { ...skill, sortOrder: index + 1 } : null;
          })
          .filter(Boolean),
      } as AiSettingsSnapshot;
      return aiSettingsSnapshot.editorSkills;
    });
    mockAiExecutionSettingsUpsert.mockImplementation(async (input) => input);
    mockAiNetworkSettingsUpsert.mockImplementation(async (input) => {
      const saved = {
        mode: input.mode,
        proxyUrl: input.proxyUrl,
        username: input.username ?? null,
        hasStoredPassword: Boolean(input.password),
      };
      aiSettingsSnapshot = { ...aiSettingsSnapshot, network: saved };
      return saved;
    });
  });

  it("appends discovered and pasted models without duplicating credentials or names", async () => {
    mockAiProviderModels.mockResolvedValue(["gpt-5.4-mini","vision"]);
    mockAiProviderSave.mockResolvedValue(aiSettingsSnapshot);
    renderPanel();
    fireEvent.click((await screen.findAllByRole("button",{name:"编辑连接与模型"}))[0]);
    fireEvent.click(screen.getByRole("button",{name:"从服务商获取模型列表"}));
    fireEvent.click(await screen.findByLabelText("vision"));
    fireEvent.click(screen.getByRole("button",{name:"添加所选模型"}));
    fireEvent.change(screen.getByLabelText("批量添加模型（每行一个 ID）"), {target:{value:"vision\nfast\nfast"}});
    fireEvent.click(screen.getByRole("button",{name:"添加到模型列表"}));
    fireEvent.click(screen.getByRole("button",{name:"保存连接"}));
    await waitFor(()=>expect(mockAiProviderSave).toHaveBeenCalledTimes(1));
    const request=mockAiProviderSave.mock.calls[0][0];
    expect(request.apiKey).toBeUndefined();
    expect(request.models.map((model:{defaultModel:string})=>model.defaultModel)).toEqual(["gpt-5.4-mini","vision","fast"]);
    expect(request.models.some((model:object)=>"apiKey" in model)).toBe(false);
  });

  it("deletes the default model without taking down its siblings", async () => {
    aiSettingsSnapshot.profiles.push({...aiSettingsSnapshot.profiles[0], id:3, providerId:1, defaultModel:"sibling"});
    mockAiProviderSave.mockResolvedValue({...aiSettingsSnapshot,profiles:aiSettingsSnapshot.profiles.slice(1),bindings:[]});
    renderPanel();
    fireEvent.click(await screen.findByRole("button",{name:"删除模型 gpt-5.4-mini"}));
    const dialog=await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("gpt-5.4-mini");
    expect(dialog).toHaveTextContent("助手对话");
    expect(dialog).not.toHaveTextContent("sibling");
    fireEvent.click(screen.getByRole("button",{name:"确认并保存"}));
    await waitFor(()=>expect(mockAiProviderSave).toHaveBeenCalledWith(expect.objectContaining({providerId:1,models:[expect.objectContaining({id:3})]})));
    await waitFor(()=>expect(screen.getByLabelText("通用默认模型")).toHaveValue(""));
  });

  it("allows deleting a bound provider after showing affected uses", async () => {
    renderPanel();
    await screen.findByRole("button", {name:"添加服务商"});
    fireEvent.click(screen.getAllByRole("button", {name:"编辑连接与模型"})[0]);
    fireEvent.click(screen.getByRole("button", {name:"删除服务商"}));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("通用默认模型");
    expect(mockAiProviderSave).not.toHaveBeenCalled();
    mockAiProviderSave.mockResolvedValue({...aiSettingsSnapshot, profiles:[]});
    fireEvent.click(screen.getByRole("button", {name:"确认并保存"}));
    await waitFor(()=>expect(mockAiProviderSave).toHaveBeenCalledWith(expect.objectContaining({models:[],expectedModels:[expect.objectContaining({id:1})]})));
  });

  it("selects a complete model and persists explicit clearing", async () => {
    renderPanel();
    const select = await screen.findByLabelText("通用默认模型");
    choose(select, "Gemini / gemini-2.5-flash");
    await waitFor(()=>expect(mockAiBindingUpsert).toHaveBeenCalledWith({capability:"default",useDefault:false,profileId:2}));
    await waitFor(()=>expect(select).not.toBeDisabled());
    choose(select, "关闭");
    await waitFor(()=>expect(mockAiBindingUpsert).toHaveBeenLastCalledWith({capability:"default",useDefault:false,profileId:null}));
  });

  it("keeps connection drafts while saving another use and clears credentials after address changes", async () => {
    renderPanel();
    await screen.findByRole("button", {name:"添加服务商"});
    fireEvent.click(screen.getAllByRole("button", {name:"编辑连接与模型"})[0]);
    fireEvent.change(screen.getByLabelText("连接名称"), {target:{value:"未保存名称"}});
    choose(screen.getByLabelText("图片默认模型"), "Gemini / gemini-2.5-flash");
    await waitFor(()=>expect(mockAiBindingUpsert).toHaveBeenCalled());
    expect(screen.getByLabelText("连接名称")).toHaveValue("未保存名称");
    fireEvent.change(screen.getByLabelText("服务地址"), {target:{value:"https://other.test/v1"}});
    expect(screen.getByRole("button", {name:"保存连接"})).toBeDisabled();
  });

  it("offers assistant following and explicit closing without model overrides", async () => {
    renderPanel();
    expect(await screen.findByLabelText("助手对话")).toHaveValue("follow");
    expect(screen.queryByPlaceholderText("留空则使用配置默认模型")).toBeNull();
    choose(screen.getByLabelText("助手对话"), "关闭");
    await waitFor(()=>expect(mockAiBindingUpsert).toHaveBeenCalledWith({capability:"assistant_default",useDefault:false,profileId:null}));
  });

  it("updates concurrency in advanced settings", async () => {
    renderPanel();
    choose(await screen.findByLabelText("并发任务"), "3 个任务");
    await waitFor(()=>expect(mockAiExecutionSettingsUpsert).toHaveBeenCalledWith({maxConcurrency:3}));
  });

  it("saves a custom proxy and refreshes the displayed setting", async () => {
    const user = userEvent.setup();
    renderPanel();

    const mode = await screen.findByLabelText("连接方式");
    expect(mode).toHaveValue("system");
    choose(mode, "自定义代理");
    await user.type(screen.getByLabelText("代理地址"), "http://127.0.0.1:7890");
    await user.click(screen.getByRole("button", { name: "保存连接方式" }));

    await waitFor(() =>
      expect(mockAiNetworkSettingsUpsert).toHaveBeenCalledWith(
        { mode: "custom", proxyUrl: "http://127.0.0.1:7890", username: null },
      ),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "保存连接方式" })).toBeDisabled());
    expect(screen.getByLabelText("代理地址")).toHaveValue("http://127.0.0.1:7890");
    expect(mockSetStatus).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "success", message: "AI 连接设置已保存" }),
    );
  });

  it("saves separate proxy credentials without displaying the saved password", async () => {
    const user = userEvent.setup();
    renderPanel();

    choose(await screen.findByLabelText("连接方式"), "自定义代理");
    await user.type(screen.getByLabelText("代理地址"), "http://127.0.0.1:7890");
    await user.type(screen.getByLabelText("代理用户名（可选）"), "proxy-user");
    await user.type(screen.getByLabelText("代理密码（可选）"), "proxy-secret");
    await user.click(screen.getByRole("button", { name: "保存连接方式" }));

    await waitFor(() => expect(mockAiNetworkSettingsUpsert).toHaveBeenCalledWith(
      { mode: "custom", proxyUrl: "http://127.0.0.1:7890", username: "proxy-user", password: "proxy-secret" },
    ));
    await waitFor(() => expect(screen.getByLabelText("代理密码（可选）")).toHaveValue(""));
    expect(screen.getByLabelText("代理密码（可选）")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("代理密码（可选）")).toHaveAttribute("placeholder", "已保存，留空保持");
    expect(aiSettingsSnapshot.network).toEqual({
      mode: "custom", proxyUrl: "http://127.0.0.1:7890", username: "proxy-user", hasStoredPassword: true,
    });
  });

  it("omits a blank password when the username changes and lets the backend clear the old secret", async () => {
    const user = userEvent.setup();
    aiSettingsSnapshot = {
      ...aiSettingsSnapshot,
      network: {
        mode: "custom", proxyUrl: "http://127.0.0.1:7890", username: "proxy-user", hasStoredPassword: true,
      },
    };
    mockAiNetworkSettingsUpsert.mockImplementation(async (input) => {
      const saved = {
        mode: input.mode,
        proxyUrl: input.proxyUrl,
        username: input.username,
        hasStoredPassword: false,
      };
      aiSettingsSnapshot = { ...aiSettingsSnapshot, network: saved };
      return saved;
    });
    renderPanel();

    await screen.findByLabelText("代理密码（可选）");
    await user.type(screen.getByLabelText("代理用户名（可选）"), "2");
    await user.click(screen.getByRole("button", { name: "保存连接方式" }));
    await waitFor(() => expect(mockAiNetworkSettingsUpsert).toHaveBeenCalledWith(
      { mode: "custom", proxyUrl: "http://127.0.0.1:7890", username: "proxy-user2" },
    ));
    await waitFor(() => expect(screen.queryByRole("button", { name: "清除已保存密码" })).not.toBeInTheDocument());
  });

  it("explicitly clears a saved proxy password", async () => {
    const user = userEvent.setup();
    aiSettingsSnapshot = {
      ...aiSettingsSnapshot,
      network: {
        mode: "custom", proxyUrl: "http://127.0.0.1:7890", username: "proxy-user", hasStoredPassword: true,
      },
    };
    mockAiNetworkSettingsUpsert.mockImplementation(async (input) => {
      const saved = { mode: input.mode, proxyUrl: input.proxyUrl, username: input.username, hasStoredPassword: false };
      aiSettingsSnapshot = { ...aiSettingsSnapshot, network: saved };
      return saved;
    });
    renderPanel();

    await screen.findByRole("button", { name: "清除已保存密码" });
    await user.click(screen.getByRole("button", { name: "清除已保存密码" }));
    expect(screen.getByRole("button", { name: "保留已保存密码" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存连接方式" }));
    await waitFor(() => expect(mockAiNetworkSettingsUpsert).toHaveBeenLastCalledWith(
      { mode: "custom", proxyUrl: "http://127.0.0.1:7890", username: "proxy-user", password: "" },
    ));
    await waitFor(() => expect(screen.queryByRole("button", { name: "清除已保存密码" })).not.toBeInTheDocument());
  });

  it("accepts credentials in a proxy URL and displays the cleaned address returned by the backend", async () => {
    const user = userEvent.setup();
    mockAiNetworkSettingsUpsert.mockImplementationOnce(async () => {
      const saved = {
        mode: "custom" as const,
        proxyUrl: "http://127.0.0.1:7890/",
        username: "proxy-user",
        hasStoredPassword: true,
      };
      aiSettingsSnapshot = { ...aiSettingsSnapshot, network: saved };
      return saved;
    });
    renderPanel();

    choose(await screen.findByLabelText("连接方式"), "自定义代理");
    await user.type(screen.getByLabelText("代理地址"), "http://proxy-user:proxy-secret@127.0.0.1:7890");
    await user.click(screen.getByRole("button", { name: "保存连接方式" }));

    await waitFor(() => expect(mockAiNetworkSettingsUpsert).toHaveBeenCalledWith(
      { mode: "custom", proxyUrl: "http://proxy-user:proxy-secret@127.0.0.1:7890", username: null },
    ));
    await waitFor(() => expect(screen.getByLabelText("代理地址")).toHaveValue("http://127.0.0.1:7890/"));
    expect(screen.getByLabelText("代理用户名（可选）")).toHaveValue("proxy-user");
    expect(screen.getByLabelText("代理密码（可选）")).toHaveValue("");
  });

  it("hides the proxy URL in system and direct modes", async () => {
    const user = userEvent.setup();
    aiSettingsSnapshot = {
      ...aiSettingsSnapshot,
      network: { mode: "custom", proxyUrl: "http://127.0.0.1:7890", username: null, hasStoredPassword: false },
    };
    renderPanel();

    const mode = await screen.findByLabelText("连接方式");
    expect(screen.getByLabelText("代理地址")).toHaveValue("http://127.0.0.1:7890");
    choose(mode, "系统代理（默认）");
    expect(screen.queryByLabelText("代理地址")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存连接方式" }));
    await waitFor(() => expect(mockAiNetworkSettingsUpsert).toHaveBeenCalledWith(
      { mode: "system", proxyUrl: null },
    ));
    await waitFor(() => expect(screen.getByRole("button", { name: "保存连接方式" })).toBeDisabled());
    choose(mode, "直连");
    expect(screen.queryByLabelText("代理地址")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存连接方式" }));
    await waitFor(() => expect(mockAiNetworkSettingsUpsert).toHaveBeenLastCalledWith(
      { mode: "direct", proxyUrl: null },
    ));
  });

  it("keeps a failed proxy change unsaved and shows the native error feedback", async () => {
    const user = userEvent.setup();
    mockAiNetworkSettingsUpsert.mockRejectedValueOnce(new Error("代理地址无效"));
    renderPanel();

    choose(await screen.findByLabelText("连接方式"), "自定义代理");
    await user.type(screen.getByLabelText("代理地址"), "socks5://127.0.0.1:7890");
    await user.click(screen.getByRole("button", { name: "保存连接方式" }));

    await waitFor(() => expect(mockPushToast).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "error", detail: "代理地址无效" }),
    ));
    expect(screen.getByRole("button", { name: "保存连接方式" })).toBeEnabled();
    expect(screen.getByLabelText("代理地址")).toHaveValue("socks5://127.0.0.1:7890");
    expect(aiSettingsSnapshot.network).toEqual({ mode: "system", proxyUrl: null, username: null, hasStoredPassword: false });
    expect(mockSetStatus).not.toHaveBeenCalledWith(expect.objectContaining({ tone: "success" }));
  });

  it("creates a custom editor AI skill from the settings panel", async () => {
    const user = userEvent.setup();

    renderPanel("rewrite");

    await screen.findByText("编辑器快捷操作");
    await user.click(screen.getByRole("button", { name: "新增操作" }));
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "自动", exact: true })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "翻译", exact: true }));
    expect(screen.getByRole("button", { name: "翻译", exact: true })).toHaveAttribute("aria-pressed", "true");
    await user.type(await screen.findByLabelText("操作名称"), "翻译成英文");
    expect(screen.getByText("有未保存的更改")).toBeVisible();
    expect(screen.getByRole("button", { name: "取消" })).toBeEnabled();
    await user.type(
      screen.getByPlaceholderText("比如：请保持原意，把这段文字翻译成自然、专业的英文。"),
      "请翻译成自然英文",
    );
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(mockAiEditorSkillUpsert).toHaveBeenCalledWith(
        {
          id: undefined,
          name: "翻译成英文",
          icon: "trans",
          description: "",
          prompt: "请翻译成自然英文",
          resultMode: "modify",
          showInTextMenu: true,
          showInImageMenu: false,
          profileId: null,
          sortOrder: undefined,
          enabled: true,
        },
        expect.anything(),
      ),
    );
  });

  it("keeps the only fallback selectable when image actions invalidate a text-only model", async () => {
    const user = userEvent.setup();
    aiSettingsSnapshot.profiles = [{ ...aiSettingsSnapshot.profiles[0], supportsImage: false }];
    renderPanel("rewrite");
    await user.click(await screen.findByRole("button", { name: "新增操作" }));
    await user.type(screen.getByLabelText("操作名称"), "提取要点");
    await user.type(screen.getByPlaceholderText(/比如：请保持原意/), "总结");
    const model = screen.getByRole("combobox", { name: "操作模型" });
    choose(model, "OpenAI Prod / gpt-5.4-mini");
    await user.click(screen.getByLabelText("显示在图片菜单"));
    expect(model).toHaveTextContent("原模型不可用");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    choose(model, "使用默认模型");
    expect(model).toBeDisabled();
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("disables new AI skills after the saved skill limit", async () => {
    aiSettingsSnapshot = {
      ...aiSettingsSnapshot,
      editorSkills: Array.from({ length: 24 }, (_, index) => ({
        id: `skill-${index + 1}`,
        name: `技能 ${index + 1}`,
        icon: null,
        description: null,
        prompt: `提示词 ${index + 1}`,
        resultMode: "modify",
        showInTextMenu: true,
        sortOrder: index + 1,
        enabled: true,
        createdAt: "",
        updatedAt: "",
      })),
    };

    renderPanel("rewrite");

    await screen.findByText("24/24 个操作");
    expect(screen.getByRole("button", { name: "新增操作" })).toBeDisabled();
    expect(screen.getByText(/已达到 24 个操作上限/)).toBeInTheDocument();
  });

  it("keeps an Editor Skill disclosure inert while closing and restores trigger focus", async () => {
    const user = userEvent.setup();
    aiSettingsSnapshot = {
      ...aiSettingsSnapshot,
      editorSkills: [
        {
          id: "skill-1",
          name: "提炼摘要",
          icon: null,
          description: "提炼关键信息",
          prompt: "请提炼摘要",
          resultMode: "modify",
          showInTextMenu: true,
          showInImageMenu: false,
          profileId: null,
          sortOrder: 1,
          enabled: true,
          createdAt: "",
          updatedAt: "",
        },
      ],
    };
    renderPanel("rewrite");

    await screen.findByText("提炼摘要");
    const trigger = screen.getByRole("button", { name: "展开" });
    await user.click(trigger);
    const nameInput = await screen.findByLabelText("操作名称");
    nameInput.focus();
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    const closingPanel = document.querySelector(".disclosure-presence") as HTMLElement;
    expect(trigger).toHaveFocus();
    expect(closingPanel).toHaveAttribute("data-state", "closing");
    expect(closingPanel).toHaveAttribute("aria-hidden", "true");

    act(() => vi.advanceTimersByTime(159));
    expect(document.querySelector(".disclosure-presence")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(document.querySelector(".disclosure-presence")).not.toBeInTheDocument();
  });
});

function renderPanel(section: "models" | "rewrite" = "models") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AiSettingsPanel open section={section} />
    </QueryClientProvider>,
  );
}
