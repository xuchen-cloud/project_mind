// The native host owns the General AI profile and sends its unlocked key over
// stdin. It stays in memory: never put it in DSH config, environment or history.
export const SHARED_KEY_REF = 'MIND_MAIN_AI_KEY';
export function readSharedModel(line) {
  let frame;
  try { frame = JSON.parse(line); } catch { throw new Error('Invalid main AI configuration'); }
  if (frame?.type !== 'configure') throw new Error('Invalid main AI configuration');
  const modern = Object.hasOwn(frame, 'defaultModel') || frame.provider === null;
  const values = modern ? frame.providers : [{ ...frame.provider, id: 'mind-main' }, ...(frame.providers ?? [])];
  if (!Array.isArray(values)) throw new Error('Invalid main AI configuration');
  const ids = new Set();
  const providers = values.map(value => {
    if (!value || !/^(mind-main|mind-profile-[1-9][0-9]*)$/.test(value.id) || ids.has(value.id)) throw new Error('Invalid main AI provider identity');
    ids.add(value.id);
    if (['name', 'baseUrl', 'apiKey'].some(key => typeof value[key] !== 'string') || !value.name.trim()) throw new Error('Invalid main AI configuration');
    let url;
    try { url = new URL(value.baseUrl); } catch { throw new Error('Invalid main AI endpoint'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid main AI endpoint');
    const models = modern ? value.models : [{ modelId: value.modelId, supportsImage: value.supportsImage }];
    if (!Array.isArray(models) || models.some(model => typeof model.modelId !== 'string' || !model.modelId.trim() || typeof model.supportsImage !== 'boolean')) throw new Error('Invalid main AI configuration');
    return { ...value, models, baseUrl: url.href.replace(/\/+$/, ''), keyRef: value.id === 'mind-main' ? SHARED_KEY_REF : `MIND_PROFILE_${value.id.slice('mind-profile-'.length)}_AI_KEY` };
  });
  const defaultModel = modern ? frame.defaultModel ?? null : { provider: 'mind-main', model: frame.provider.modelId };
  return { ...(modern ? {} : providers[0]), providers, defaultModel, normalized: true };
}
const configuredProviders = provider => provider.normalized ? provider.providers.filter(value => value.apiKey.trim()) : [
  { ...provider, id: 'mind-main', models: [{modelId:provider.modelId,supportsImage:provider.supportsImage}], keyRef: SHARED_KEY_REF },
  ...(provider.providers ?? []).map(value => ({ ...value, models: value.models ?? [{modelId:value.modelId,supportsImage:value.supportsImage}], keyRef: `MIND_PROFILE_${value.id.slice('mind-profile-'.length)}_AI_KEY` })),
];
export function assertSharedModelAvailable(ctx, agent, provider) {
  const selection = ctx.sessionController.agents.selectionFor(agent).current;
  if (!configuredProviders(provider).some(value => value.id === selection.provider && value.models.some(model => model.modelId === selection.model))) throw new Error('当前会话模型不可用，请选择可用模型');
}
export function installSharedModelAdmission(ctx, provider, warnings = []) {
  ctx.inject(['sessionController'], child => {
    const controller = child.sessionController;
    const original = controller.prompt;
    const catalog = controller.modelCatalog;
    child.effect(() => {
      if (warnings.length) controller.modelCatalog = async function() {
        const value = await catalog.call(controller);
        return { ...value, failures: [...value.failures, ...warnings] };
      };
      controller.prompt = async function(request, signal) {
        const resolved = await controller.resolveAgent(request.sessionId);
        if ('error' in resolved) throw resolved.error;
        assertSharedModelAvailable(child, resolved.agent, provider);
        return original.call(controller, request, signal);
      };
      return () => { controller.prompt = original; if (warnings.length) controller.modelCatalog = catalog; };
    });
  });
}

export function sharedModelPatches(provider) {
  const providers = configuredProviders(provider);
  const requested = provider.normalized ? provider.defaultModel : { provider: 'mind-main', model: provider.modelId };
  const available = requested && providers.some(value =>
    value.id === requested.provider && value.models.some(model => model.modelId === requested.model));
  // A credential pasted into a profile name must stay out of public catalogs.
  const publicName = value => providers.some(item => value.name.includes(item.apiKey))
    ? (value.id === 'mind-main' ? '默认配置' : `配置 ${value.id.slice('mind-profile-'.length)}`)
    : value.name;
  return [
    { id: 'web-runtime', config: { printUrl: false, openBrowser: false, surfaceContext: true, trustedHosts: [] } },
    { id: 'llm-deepseek', disabled: true },
    { id: 'llm-deepseek-account', disabled: true },
    { id: 'ui-settings-models', disabled: true },
    { id: 'agent-default-model', config: available ? requested : { provider: 'mind-unconfigured', model: '未选择模型' } },
    available ? { id: 'session-title-llm', config: {
      targetWords: 5, targetCjkCharacters: 10,
      maxInputBytes: 32768, maxOutputTokens: 1024, timeoutMs: 60000,
    } } : { id: 'session-title-llm', disabled: true },
    { id: 'llm-pi-ai', config: { providers: Object.fromEntries(providers.map(value => [value.id, {
      displayName: publicName(value), api: 'openai-completions', baseURL: value.baseUrl,
      apiKeyEnv: value.keyRef, models: value.models.map(model => ({ id: model.modelId, input: model.supportsImage ? ['text', 'image'] : ['text'] })),
    }])) } },
  ];
}

// Preserve the official provider's signed browser records and all other refs.
// These read-only references are supplied by the main app instead of disk.
export function installSharedCredential(ctx, provider) {
  const keys = new Map(configuredProviders(provider).map(value => [value.keyRef, value.apiKey]));
  ctx.inject(['credentials'], child => {
    const credentials = child.credentials;
    const resolve = credentials.resolve;
    const describe = credentials.describe;
    const set = credentials.set;
    const unset = credentials.unset;
    child.effect(() => {
      credentials.resolve = async ref => keys.has(ref)
        ? { value: keys.get(ref), source: 'main-app' } : resolve.call(credentials, ref);
      credentials.describe = async ref => keys.has(ref)
        ? { configured: true, source: 'main-app', writable: false } : describe.call(credentials, ref);
      credentials.set = async (ref, value) => {
        if (keys.has(ref)) throw new Error('Use the main application AI settings');
        return set.call(credentials, ref, value);
      };
      credentials.unset = async ref => {
        if (keys.has(ref)) throw new Error('Use the main application AI settings');
        return unset.call(credentials, ref);
      };
      return () => { credentials.resolve = resolve; credentials.describe = describe;
        credentials.set = set; credentials.unset = unset; };
    });
  });
}
