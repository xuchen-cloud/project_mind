// Trusted carrier boundary for the isolated official client. Never expose its
// constructor, approved inventory, byte reader or executor to plugin code.
const types = {
  script: { mime: ['text/javascript', 'application/javascript'], limit: 8 * 1024 * 1024 },
  style: { mime: ['text/css'], limit: 1024 * 1024 },
  image: { mime: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'], limit: 4 * 1024 * 1024 },
  font: { mime: ['font/woff2', 'font/woff', 'font/ttf', 'font/otf'], limit: 4 * 1024 * 1024 },
}
const scopeKeys = ['workspaceId', 'projectId', 'sessionId', 'generation']
function validReference(reference) {
  if (typeof reference !== 'string' || !(reference.startsWith('/') || reference.startsWith('plugins/')) || reference.startsWith('//') || /[\\#\s]/.test(reference)) return false
  try {
    return reference.split('?')[0].split('/').every(part => {
      const decoded = decodeURIComponent(part)
      return decoded !== '.' && decoded !== '..' && !/[\/\\\x00-\x1f]/.test(decoded)
    })
  } catch { return false }
}
function denied(detail) { return new Error(`Plugin resource denied: ${detail}`) }

/**
 * The caller is trusted Mind code. readResource is a private Host byte channel,
 * not fetch. executeBundle executes synchronously in the isolated client realm;
 * navigate accepts a fixed page intent, never a plugin URL or native command.
 */
export async function createPluginAdmission({ scope, getScope, packages, resources,
  readResource, executeBundle, createAssetUrl, revokeAssetUrl, navigate }) {
  const approvedScope = Object.freeze(Object.fromEntries(scopeKeys.map(key => [key, scope[key]])))
  const inventory = new Map()
  const urls = new Map()
  let revoked = false
  function revoke() {
    if (revoked) return
    revoked = true
    for (const url of urls.values()) revokeAssetUrl(url)
    urls.clear()
  }
  function assertActive() {
    if (revoked) throw new Error('Plugin authorization revoked')
    const current = getScope()
    if (!current || scopeKeys.some(key => current[key] !== approvedScope[key])) {
      revoke()
      throw new Error('Plugin authorization scope expired')
    }
  }
  function find(reference, script) {
    assertActive()
    const row = inventory.get(reference)
    if (!row || (row.kind === 'script') !== script) throw denied('unapproved resource')
    return row
  }
  async function read(row) {
    assertActive()
    const result = await readResource(row.reference)
    assertActive()
    if (result.redirected || result.mimeType !== row.mimeType || !(result.bytes instanceof Uint8Array) || result.bytes.byteLength !== row.size) {
      throw denied('MIME, size or redirect mismatch')
    }
    // Own the verified bytes so a transport buffer cannot change after hashing.
    const bytes = new Uint8Array(result.bytes)
    const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    assertActive()
    const digest = [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, '0')).join('')
    if (digest !== row.sha256) throw denied('digest mismatch')
    return bytes
  }
  try {
    assertActive()
    for (const source of resources) {
      const row = { ...source }
      if (!Object.hasOwn(packages, row.packageName) || packages[row.packageName] !== row.version) throw denied('package version mismatch')
      const type = types[row.kind]
      if (!validReference(row.reference) || inventory.has(row.reference) || !type || !type.mime.includes(row.mimeType) ||
        !Number.isSafeInteger(row.size) || row.size < 0 || row.size > type.limit || !/^[a-f0-9]{64}$/.test(row.sha256)) throw denied('invalid resource metadata')
      inventory.set(row.reference, Object.freeze(row))
    }
    // Official require.asset is synchronous. Only verified local Blob URLs may
    // leave this boundary; no direct Host/network URL escapes to the renderer.
    for (const row of inventory.values()) {
      if (row.kind === 'script') continue
      const bytes = await read(row)
      const url = createAssetUrl(bytes, row.mimeType)
      if (typeof url !== 'string' || !url.startsWith('blob:')) throw denied('asset URL is not local')
      urls.set(row.reference, url)
    }
  } catch (error) { revoke(); throw error }
  return Object.freeze({
    async loadBundle(reference) {
      const row = find(reference, true)
      const bytes = await read(row)
      assertActive()
      await executeBundle(new TextDecoder('utf-8', { fatal: true }).decode(bytes), reference)
      assertActive()
    },
    resolveAsset(reference) {
      find(reference, false)
      return urls.get(reference)
    },
    openPage(intent) {
      assertActive()
      if (!intent || intent.page !== 'table-results' || Object.keys(intent).length !== 1) throw new Error('Plugin page intent denied')
      return navigate({ page: 'table-results', scope: approvedScope })
    },
    guard(callback) {
      return (...args) => { assertActive(); return callback(...args) }
    },
    rpc() { assertActive(); throw new Error('Plugin RPC denied: no methods approved') },
    revoke,
  })
}
