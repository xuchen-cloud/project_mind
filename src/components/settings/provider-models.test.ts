import { describe, expect, it } from "vitest";
import { parseModelIds, providerSaveDraft } from "./provider-models";
describe("provider models", () => {
  it("deduplicates pasted IDs preserving case", () => {
    expect(parseModelIds(" fast\nvision\nfast\nFAST ")).toEqual(["fast", "vision", "FAST"]);
  });
  it("starts a connection with explicit empty credentials", () => {
    expect(providerSaveDraft([])).toMatchObject({ apiKey: "", models: [] });
  });
});
import { assistantModel } from "../../lib/agent-model";
import type { AiSettingsSnapshot } from "../../lib/types";
it("assistant respects explicit closing and unreadable credentials", () => {
  const settings = {
    profiles: [
      {
        id: 1,
        name: "团队",
        defaultModel: "text",
        enabled: true,
        providerFamily: "openai_compatible",
        supportsText: true,
        hasStoredKey: true,
        keyReadable: false,
      },
    ],
    bindings: [{ capability: "default", profileId: 1, useDefault: false }],
  } as AiSettingsSnapshot;
  expect(assistantModel(settings).ready).toBe(false);
  expect(assistantModel(settings).reason).toContain("密钥不可读");
  settings.bindings.push({
    capability: "assistant_default",
    profileId: null,
    useDefault: false,
    updatedAt: "",
  });
  expect(assistantModel(settings).ready).toBe(false);
  expect(assistantModel(settings).label).toBe("尚未配置助手模型");
});
