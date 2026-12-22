import { AI_CAPABILITY_OPTIONS } from "../../lib/constants";
import { bindingForCapability } from "../../lib/ai";
import type { AiSettingsSnapshot } from "../../lib/types";

import type { AiProviderProfileRecord, AiProviderSaveInput } from "../../lib/types";
export function parseModelIds(value: string) {
  return [
    ...new Set(
      value
        .split(/\r?\n/)
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}
export function providerSaveDraft(profiles: AiProviderProfileRecord[]): AiProviderSaveInput {
  const first = profiles[0];
  return {
    providerId: first?.providerId ?? first?.id,
    expectedModels: profiles.map(({ id, updatedAt }) => ({ id, updatedAt })),
    name: first?.name ?? "",
    providerFamily: first?.providerFamily ?? "openai_compatible",
    baseUrl: first?.baseUrl ?? "https://api.openai.com/v1",
    apiKey: first ? undefined : "",
    models: profiles.map(({ id, defaultModel, supportsText, supportsImage, supportsFile, enabled }) => ({
      id,
      defaultModel,
      supportsText,
      supportsImage,
      supportsFile,
      enabled,
    })),
  };
}

export function affectedUses(snapshot: AiSettingsSnapshot, draft: AiProviderSaveInput) {
  const affected = (id: number | null | undefined, image = false, chat = false) => {
    const stored = snapshot.profiles.find((profile) => profile.id === id);
    if (!stored || (stored.providerId ?? stored.id) !== draft.providerId) return false;
    const next = draft.models.find((model) => model.id === id);
    return (
      !next ||
      !next.enabled ||
      !next.supportsText ||
      (image && !next.supportsImage) ||
      (chat && draft.providerFamily !== "openai_compatible")
    );
  };
  const defaults = AI_CAPABILITY_OPTIONS.filter(({ value }) => {
    const binding = bindingForCapability(snapshot, value);
    const effective = binding.useDefault ? bindingForCapability(snapshot, "default") : binding;
    return affected(effective.profileId, value === "image_default", value === "assistant_default");
  }).map(({ label }) => label);
  const actions = snapshot.editorSkills
    .filter((skill) => skill.enabled && affected(skill.profileId, skill.showInImageMenu))
    .map((skill) => "快捷操作 · " + skill.name);
  return [...defaults, ...actions];
}
