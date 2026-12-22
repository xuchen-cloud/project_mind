import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSharedModel, sharedModelPatches, installSharedCredential, SHARED_KEY_REF } from '../scripts/shared-model.mjs';
const provider = { name: 'Main general', baseUrl: 'https://example.test/v1/', modelId: 'shared-model', apiKey: 'synthetic-pipe-key', supportsImage: true };

test('native configuration maps the main model only and never places its secret in patches', () => {
  const parsed = readSharedModel(JSON.stringify({ type: 'configure', provider }));
  const patches = sharedModelPatches(parsed);
  assert.equal(parsed.baseUrl, 'https://example.test/v1');
  assert.ok(!JSON.stringify(patches).includes(provider.apiKey));
  assert.deepEqual(patches.find(patch => patch.id === 'agent-default-model').config, { provider: 'mind-main', model: provider.modelId });
  assert.equal(patches.find(patch => patch.id === 'ui-settings-models').disabled, true);
  assert.deepEqual(patches.find(patch => patch.id === 'llm-pi-ai').config.providers['mind-main'].models[0].input, ['text', 'image']);
});

test('invalid native frames reject without revealing key or input content', () => {
  for (const value of ['broken', JSON.stringify({ type: 'shutdown', provider }), JSON.stringify({ type: 'configure', provider: { ...provider, baseUrl: 'https://key:secret@example.test' } }), JSON.stringify({ type: 'configure', provider: { ...provider, modelId: '' } })]) {
    assert.throws(() => readSharedModel(value), error => !error.message.includes(provider.apiKey) && /^Invalid main AI/.test(error.message));
  }
});

test('shared key is read-only memory while signed browser records keep their original provider', async () => {
  const credentials = {
    async resolve(ref) { return { value: `local:${ref}` }; },
    async describe() { return { configured: true, writable: true }; },
    async set(ref, value) { return `${ref}:${value}`; }, async unset(ref) { return ref; },
  };
  const original = { ...credentials };
  let release;
  installSharedCredential({ inject(names, apply) {
    assert.deepEqual(names, ['credentials']); apply({ credentials, effect(register) { release = register(); } });
  } }, provider);
  assert.deepEqual(await credentials.resolve(SHARED_KEY_REF), { value: provider.apiKey, source: 'main-app' });
  assert.deepEqual(await credentials.describe(SHARED_KEY_REF), { configured: true, source: 'main-app', writable: false });
  assert.deepEqual(await credentials.resolve('OTHER_KEY'), { value: 'local:OTHER_KEY' });
  await assert.rejects(credentials.set(SHARED_KEY_REF, 'another'), /main application AI settings/);
  await assert.rejects(credentials.unset(SHARED_KEY_REF), /main application AI settings/);
  assert.equal(await credentials.set('OTHER_KEY', 'test'), 'OTHER_KEY:test');
  release();
  assert.equal(credentials.resolve, original.resolve);
});

const alternative = { ...provider, id: 'mind-profile-42', name: 'Alternative', modelId: 'alternative-model', apiKey: 'separate-pipe-key', supportsImage: false };
test('multiple configured providers have separate memory credentials and secret-free patches', async () => {
  const parsed = readSharedModel(JSON.stringify({ type: 'configure', provider, providers: [alternative] }));
  const patches = sharedModelPatches(parsed);
  const models = patches.find(patch => patch.id === 'llm-pi-ai').config.providers;
  assert.deepEqual(Object.keys(models), ['mind-main', alternative.id]);
  assert.notEqual(models['mind-main'].apiKeyEnv, models[alternative.id].apiKeyEnv);
  for (const key of [provider.apiKey, alternative.apiKey]) assert.ok(!JSON.stringify(patches).includes(key));
  const credentials = { async resolve(ref) { return { value: ref }; }, async describe() { return {}; }, async set() {}, async unset() {} };
  installSharedCredential({ inject(_, apply) { apply({ credentials, effect(register) { register(); } }); } }, parsed);
  for (const [id, key] of [['mind-main', provider.apiKey], [alternative.id, alternative.apiKey]]) {
    const ref = models[id].apiKeyEnv;
    assert.equal((await credentials.resolve(ref)).value, key);
    assert.equal((await credentials.describe(ref)).writable, false);
    await assert.rejects(credentials.set(ref, 'replacement'), /main application/);
    await assert.rejects(credentials.unset(ref), /main application/);
  }
});

test('alternative frames reject duplicate/reserved identities and invalid endpoints without secrets', () => {
  for (const providers of [[{ ...alternative, id: 'mind-main' }], [alternative, alternative], [{ ...alternative, baseUrl: 'https://secret@example.test' }]]) {
    assert.throws(() => readSharedModel(JSON.stringify({ type: 'configure', provider, providers })), error => !error.message.includes(alternative.apiKey));
  }
});

// These are fixed synthetic keys; assertion messages never include key values or patches.
const catalogLabelCases = [
  { label: 'main name repeats its own key', mainName: `主配置 ${provider.apiKey} / ${provider.apiKey}`, alternativeName: '备用模型 · 日本語 🌙' },
  { label: 'main name repeats the alternative key', mainName: `主配置 ${alternative.apiKey} / ${alternative.apiKey}`, alternativeName: '备用模型 · 日本語 🌙' },
  { label: 'alternative name repeats its own key', mainName: '主模型 · café 🧠', alternativeName: `备用配置 ${alternative.apiKey} / ${alternative.apiKey}` },
  { label: 'alternative name repeats the main key', mainName: '主模型 · café 🧠', alternativeName: `备用配置 ${provider.apiKey} / ${provider.apiKey}` },
  { label: 'both names repeat both keys', mainName: `主 ${provider.apiKey} ${alternative.apiKey} ${provider.apiKey} ${alternative.apiKey}`, alternativeName: `备用 ${alternative.apiKey} ${provider.apiKey} ${alternative.apiKey} ${provider.apiKey}` },
  { label: 'names consist only of their own keys', mainName: provider.apiKey, alternativeName: alternative.apiKey },
  { label: 'names consist only of each other key', mainName: alternative.apiKey, alternativeName: provider.apiKey },
  { label: 'ordinary Unicode names remain unchanged', mainName: '主模型 · café 🧠', alternativeName: '备用模型 · 日本語 🌙' },
];

for (const { label, mainName, alternativeName } of catalogLabelCases) {
  test(`public model catalog labels: ${label}`, async t => {
    const parsed = readSharedModel(JSON.stringify({
      type: 'configure', provider: { ...provider, name: mainName },
      providers: [{ ...alternative, name: alternativeName }],
    }));
    const patches = sharedModelPatches(parsed);
    const models = patches.find(patch => patch.id === 'llm-pi-ai').config.providers;
    assert.deepEqual(Object.keys(models), ['mind-main', 'mind-profile-42']);
    assert.deepEqual(patches.find(patch => patch.id === 'agent-default-model').config, { provider: 'mind-main', model: 'shared-model' });
    assert.equal(models['mind-main'].models[0].id, 'shared-model');
    assert.equal(models['mind-profile-42'].models[0].id, 'alternative-model');
    assert.equal(models['mind-main'].apiKeyEnv, SHARED_KEY_REF);
    assert.equal(models['mind-profile-42'].apiKeyEnv, 'MIND_PROFILE_42_AI_KEY');

    const credentials = { async resolve(ref) { return { value: `local:${ref}` }; } };
    installSharedCredential({ inject(_, apply) {
      apply({ credentials, effect(register) { t.after(register()); } });
    } }, parsed);
    for (const [id, key] of [['mind-main', provider.apiKey], ['mind-profile-42', alternative.apiKey]]) {
      const resolved = await credentials.resolve(models[id].apiKeyEnv);
      assert.ok(resolved.value === key, 'credential resolution must preserve the configured key');
      assert.equal(resolved.source, 'main-app');
    }
    assert.deepEqual(await credentials.resolve('OTHER_KEY'), { value: 'local:OTHER_KEY' });

    const keys = [provider.apiKey, alternative.apiKey];
    for (const [id, name] of [['mind-main', mainName], ['mind-profile-42', alternativeName]]) {
      const displayName = models[id].displayName;
      assert.ok(typeof displayName === 'string' && displayName.trim().length > 0, 'public display names must remain nonempty');
      if (keys.every(key => !name.includes(key))) {
        assert.ok(displayName === name, 'ordinary Unicode display names must remain unchanged');
      }
    }
    assert.ok(keys.every(key => !JSON.stringify(patches).includes(key)), 'public patches must not contain any configured key');
  });
}


test('multi-model frame keeps identities and omits credentialless routes with an unconfigured default', () => {
  const parsed = readSharedModel(JSON.stringify({type:'configure',provider:null,defaultModel:null,providers:[
    {id:'mind-profile-123',name:'Provider',baseUrl:'https://example.test/v1',apiKey:'secret',models:[{modelId:'one',supportsImage:false},{modelId:'two',supportsImage:true}]},
    {id:'mind-profile-124',name:'No key',baseUrl:'https://example.test/v1',apiKey:'',models:[{modelId:'three',supportsImage:false}]}
  ]}));
  const patches=sharedModelPatches(parsed);
  assert.deepEqual(patches.find(p=>p.id==='agent-default-model').config,{provider:'mind-unconfigured',model:'未选择模型'});
  const routes=patches.find(p=>p.id==='llm-pi-ai').config.providers;
  assert.deepEqual(Object.keys(routes),['mind-profile-123']);
  assert.deepEqual(routes['mind-profile-123'].models.map(model=>model.id),['one','two']);
  assert.equal(patches.find(p=>p.id==='session-title-llm').disabled,true);
});
