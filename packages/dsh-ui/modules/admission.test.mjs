import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createPluginAdmission } from './admission.mjs'

const scope = { workspaceId: 'ws-a', projectId: 'project-a', sessionId: 'session-a', generation: 1 }
const script = new TextEncoder().encode('globalThis.sampleLoaded = true')
const image = new Uint8Array([137, 80, 78, 71])
const resource = (reference, bytes, kind, mimeType) => ({ reference, packageName: 'mind-trusted-sample', version: '1.0.0', kind, mimeType, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
const bundle = resource('plugins/??mind-trusted-sample/client.js&rev=abc', script, 'script', 'text/javascript')
const asset = resource('/plugins/mind-trusted-sample/assets/icon.123.png', image, 'image', 'image/png')
function fixture(overrides = {}) {
  let current = { ...scope }
  const executed = [], navigated = [], revoked = [], reads = []
  const options = {
    scope, getScope: () => current,
    packages: { 'mind-trusted-sample': '1.0.0' }, resources: [{ ...bundle }, { ...asset }],
    readResource: async reference => {
      reads.push(reference)
      return { bytes: reference === bundle.reference ? script : image, mimeType: reference === bundle.reference ? bundle.mimeType : asset.mimeType }
    },
    executeBundle: async (text, reference) => executed.push([text, reference]),
    createAssetUrl: () => 'blob:trusted/icon', revokeAssetUrl: url => revoked.push(url),
    navigate: intent => navigated.push(intent),
    ...overrides,
  }
  return { options, executed, navigated, revoked, reads, change: patch => { current = { ...current, ...patch } } }
}

test('approved script and sync asset use checked bytes; page goes through scoped host navigation', async () => {
  const f = fixture(), access = await createPluginAdmission(f.options)
  assert.equal(access.resolveAsset(asset.reference), 'blob:trusted/icon')
  await access.loadBundle(bundle.reference)
  assert.deepEqual(f.executed, [[new TextDecoder().decode(script), bundle.reference]])
  access.openPage({ page: 'table-results' })
  assert.deepEqual(f.navigated, [{ page: 'table-results', scope }])
  assert.throws(() => access.openPage({ page: 'terminal' }), /page/)
  assert.throws(() => access.openPage({ page: 'table-results', url: 'file:///secret' }), /page/)
  assert.throws(() => access.rpc('terminal.execute', {}), /RPC/)
})

test('unknown, stale version and traversal resources fail before reading', async () => {
  const f = fixture(), access = await createPluginAdmission(f.options)
  const count = f.reads.length
  for (const reference of ['https://evil.test/a.js', '//evil.test/a.js', '/plugins/../secret', '/plugins/%2e%2e/secret', '/plugins/%2e%2e%2fsecret', bundle.reference + '1']) {
    await assert.rejects(access.loadBundle(reference), /resource/)
    assert.throws(() => access.resolveAsset(reference), /resource/)
  }
  assert.equal(f.reads.length, count)
  await assert.rejects(createPluginAdmission({ ...f.options, packages: { 'mind-trusted-sample': '2.0.0' } }), /version/)
})

test('digest, byte size, kind, MIME, budget and redirected resources are rejected', async () => {
  for (const altered of [
    { sha256: '0'.repeat(64) }, { size: image.length + 1 },
    { kind: 'script' }, { mimeType: 'text/html' }, { size: 100_000_000 },
  ]) {
    const f = fixture({ resources: [{ ...asset, ...altered }] })
    await assert.rejects(createPluginAdmission(f.options), /resource/)
  }
  for (const reply of [ { bytes: image, mimeType: 'text/html' }, { bytes: image, mimeType: 'image/png', redirected: true } ]) {
    const f = fixture({ resources: [asset], readResource: async () => reply })
    await assert.rejects(createPluginAdmission(f.options), /resource/)
  }
})

test('scope changes and explicit revocation invalidate all capabilities and callbacks', async () => {
  for (const key of ['workspaceId', 'projectId', 'sessionId', 'generation']) {
    const f = fixture(), access = await createPluginAdmission(f.options)
    let called = false
    const callback = access.guard(() => { called = true })
    f.change({ [key]: key === 'generation' ? 2 : 'other' })
    assert.throws(() => callback(), /scope|revoked/)
    assert.throws(() => access.openPage({ page: 'table-results' }), /scope|revoked/)
    assert.throws(() => access.resolveAsset(asset.reference), /scope|revoked/)
    await assert.rejects(access.loadBundle(bundle.reference), /scope|revoked/)
    assert.equal(called, false)
    assert.deepEqual(f.revoked, ['blob:trusted/icon'])
  }
  const f = fixture(), access = await createPluginAdmission(f.options)
  access.revoke(); access.revoke()
  assert.throws(access.guard(() => {}), /revoked/)
  assert.deepEqual(f.revoked, ['blob:trusted/icon'])
})

test('pending read and digest cannot execute after scope change or revoke', async () => {
  for (const revoke of [true, false]) {
    let finish
    const f = fixture({ resources: [bundle], readResource: () => new Promise(resolve => { finish = resolve }) })
    const access = await createPluginAdmission(f.options)
    const pending = access.loadBundle(bundle.reference)
    if (revoke) access.revoke(); else f.change({ projectId: 'project-b' })
    finish({ bytes: script, mimeType: bundle.mimeType })
    await assert.rejects(pending, /scope|revoked/)
    assert.deepEqual(f.executed, [])
  }
})

test('failed initialization cleans up assets; a fresh approval can recover', async () => {
  const f = fixture({ resources: [asset, { ...asset, reference: asset.reference + '.2' }] })
  let reads = 0
  f.options.readResource = async () => { if (++reads > 1) throw new Error('disconnected'); return { bytes: image, mimeType: asset.mimeType } }
  await assert.rejects(createPluginAdmission(f.options), /disconnected/)
  assert.deepEqual(f.revoked, ['blob:trusted/icon'])
  const retry = fixture(), access = await createPluginAdmission(retry.options)
  await access.loadBundle(bundle.reference)
  assert.equal(retry.executed.length, 1)
})

test('approval is a snapshot; a delayed asset cannot initialize under a new session', async () => {
  let finish
  const f = fixture({ resources: [asset], readResource: () => new Promise(resolve => { finish = resolve }) })
  const pending = createPluginAdmission(f.options)
  f.change({ sessionId: 'session-b' })
  finish({ bytes: image, mimeType: asset.mimeType })
  await assert.rejects(pending, /scope|revoked/)
  assert.deepEqual(f.revoked, [])
  const ready = fixture(), access = await createPluginAdmission(ready.options)
  ready.options.resources[0].sha256 = '0'.repeat(64)
  await access.loadBundle(bundle.reference)
  assert.equal(ready.executed.length, 1)
})

test('unsafe paths cannot enter an otherwise trusted resource inventory', async () => {
  for (const reference of ['https://evil.test/icon.png', '//evil.test/icon.png', '/plugins/%2e%2e/secret', '/plugins/%2e%2e%2fsecret', '/plugins/%5csecret', '/plugins/%00secret', 'plugins/??../secret&rev=a', 'plugins/??%2e%2e%2fsecret&rev=a']) {
    const f = fixture({ resources: [{ ...asset, reference }] })
    await assert.rejects(createPluginAdmission(f.options), /resource/)
    assert.deepEqual(f.reads, [])
  }
})

test('a script changed after approval never executes; original bytes can retry', async () => {
  let corrupted = true
  const f = fixture({ resources: [bundle], readResource: async () => ({ bytes: corrupted ? new Uint8Array(script.length) : script, mimeType: bundle.mimeType }) })
  const access = await createPluginAdmission(f.options)
  await assert.rejects(access.loadBundle(bundle.reference), /digest/)
  assert.deepEqual(f.executed, [])
  corrupted = false
  await access.loadBundle(bundle.reference)
  assert.equal(f.executed.length, 1)
})
