// Run with Node's test runner after the real mind binary has been built:
//   node --test scripts/cli-usability.test.mjs
// MIND_CLI_TEST_BINARY overrides target/debug/mind[.exe]. No mock binary or
// automatic build is used. MIND_CLI_TEST_PWSH optionally selects PowerShell 7.
// PowerShell tests exercise its real parser -> native mind argv, on the current
// host OS. Running them on macOS does not validate Windows or PowerShell 5.1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const binary = path.resolve(process.env.MIND_CLI_TEST_BINARY
  ?? path.join(repo, 'src-tauri', 'target', 'debug', process.platform === 'win32' ? 'mind.exe' : 'mind'));
const binding = { workspaceId: 'cli-usability-fixture', generation: 'isolated-open-1' };
const object = { workspaceId: binding.workspaceId, scope: { kind: 'workspace' }, kind: 'record', id: '44' };
const revision = `sha256:${'a'.repeat(64)}`;
const sourceRef = { object, revision, title: '隔离测试：火车排期', fileVersion: null,
  recordVersion: null, blockId: null, locator: null, excerpt: '' };
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
// PowerShell treats all five of these characters as single-quote delimiters.
// Double the original code point instead of replacing a smart quote with ASCII.
const psLiteral = value => `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, quote => quote + quote)}'`;
// PowerShell's Windows host may re-emit native lines with CRLF. Normalize only
// that transport newline; pattern quotes, backslashes and path prefixes stay exact.
const normalizePowerShellNewlines = text => text.replaceAll('\r\n', '\n');
const utf8Bom = value => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(value, 'utf8')]);
const utf16LE = value => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(value, 'utf16le')]);
const business = result => result.calls.filter(call => call.route === '/v1/call');

function recordPage(text, overrides = {}) {
  const lines = text === '' ? 0 : text.split('\n').length - Number(text.endsWith('\n'));
  return { sourceRef, text, spans: [], nextCursor: null, complete: true, rangeComplete: true,
    headRevision: 7, format: 'markdown',
    window: { offset: 1, limit: null, totalLines: lines, startLine: 1, endLine: lines }, ...overrides };
}
function recordHandler(body, options = {}) {
  return request => {
    assert.equal(request.method, 'record.get');
    assert.deepEqual(request.params.object, object);
    assert.equal(request.params.format, 'markdown');
    return recordPage(body, options);
  };
}
function expectExit(result, code) {
  assert.equal(result.code, code, `exit ${result.code}, expected ${code}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
}
function assertOneConnection(result) {
  assert.equal(result.calls.filter(call => call.route === '/v1/connect').length, 1);
}
function spawnCaptured(executable, args, { env, stdin = '', onStdout, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(executable, args, { env, cwd: repo, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', firstOutputMs = null, callbackError;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out after ${timeout}ms: ${path.basename(executable)} ${args.slice(0, 3).join(' ')}`));
    }, timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      firstOutputMs ??= performance.now() - started;
      stdout += chunk;
      try { onStdout?.(stdout, performance.now() - started); }
      catch (error) { callbackError = error; child.kill(); }
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (callbackError) reject(callbackError);
      else resolve({ code, signal, stdout, stderr, firstOutputMs, totalMs: performance.now() - started });
    });
    // Commands which reject arguments before consuming stdin can close the pipe.
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') { child.kill(); reject(error); } });
    child.stdin.end(stdin);
  });
}
async function powershell(env) {
  const candidates = process.env.MIND_CLI_TEST_PWSH ? [process.env.MIND_CLI_TEST_PWSH]
    : ['pwsh', ...(process.platform === 'darwin' ? ['/tmp/mind-cli-pwsh-7.6.9/pwsh'] : [])];
  for (const executable of candidates) {
    try {
      const result = await spawnCaptured(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        '$PSVersionTable.PSVersion.ToString(); $PSNativeCommandArgumentPassing'], { env, timeout: 10000 });
      if (result.code === 0 && /^7\./m.test(result.stdout)) return { executable, version: result.stdout.trim() };
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'ENOEXEC'].includes(error.code)) throw error;
    }
  }
  return undefined;
}
async function fixture(t) {
  assert.ok((await stat(binary)).isFile(), `Build the real mind binary first: ${binary}`);
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'mind-cli-usability-中文 空格-')));
  const token = `synthetic-${randomUUID()}`;
  const grant = 'a'.repeat(32);
  let active;
  const server = createServer(async (request, response) => {
    const run = active;
    try {
      assert.ok(run, 'unexpected request outside an active test command');
      assert.equal(request.headers.authorization, `Bearer ${token}`);
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      run.calls.push({ route: request.url, ...body });
      assert.equal(body.instanceId, 'isolated-cli-usability');
      assert.equal(body.grantId, grant);
      assert.ok(body.requestId);
      let data;
      if (request.url === '/v1/connect') {
        assert.equal(await realpath(body.workspacePath), root);
        data = binding;
      } else {
        assert.equal(request.url, '/v1/call');
        assert.deepEqual(body.binding, binding);
        data = await run.handler(body);
      }
      response.setHeader('Content-Type', 'application/json');
      if (data?.$error) response.end(JSON.stringify({ apiVersion: 1, requestId: body.requestId, ok: false, error: data.$error }));
      else response.end(JSON.stringify({ apiVersion: 1, requestId: body.requestId, ok: true, data }));
    } catch (error) {
      run?.errors.push(error);
      response.statusCode = 500;
      response.end('Isolated test Bridge assertion failed');
    }
  });
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const discovery = path.join(root, 'discovery.json');
  await writeFile(discovery, JSON.stringify({ instanceId: 'isolated-cli-usability', port: server.address().port, endpointVersion: 1 }));
  // Explicitly remove ambient Mind bindings and proxy settings. No user token,
  // discovery file, Workspace, or running application is contacted by the test.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith('PROJECT_MIND_') && !/^(https?|all|no)_proxy$/i.test(key)));
  Object.assign(env, { PROJECT_MIND_CLI_DISCOVERY: discovery, PROJECT_MIND_CLI_TOKEN: token,
    PROJECT_MIND_WORKSPACE: root, PROJECT_MIND_CONNECTION: grant, PROJECT_MIND_WORKSPACE_SCOPE: '1',
    NO_PROXY: '127.0.0.1,localhost' });
  async function run(args, handler, options = {}) {
    assert.equal(active, undefined, 'fixture commands must run sequentially');
    const state = { handler, calls: [], errors: [] };
    active = state;
    try {
      const result = options.shell
        ? await spawnCaptured(options.shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          `& ${psLiteral(binary)} ${args.map(psLiteral).join(' ')}; exit $LASTEXITCODE`], { env, ...options })
        : await spawnCaptured(binary, args, { env, ...options });
      assert.deepEqual(state.errors.map(error => error.stack), [], `Bridge assertions failed:\n${state.errors.map(String).join('\n')}`);
      return { ...result, calls: state.calls };
    } finally { active = undefined; }
  }
  return { root, env, run };
}

test('compiled mind CLI usability through an isolated native HTTP Bridge', { timeout: 180000 }, async t => {
  const f = await fixture(t);
  await t.test('real binary is mandatory and runs without the application', async () => {
    const result = await f.run(['--version'], () => { throw new Error('version must be local'); });
    expectExit(result, 0);
    assert.match(result.stdout, /^mind \d+\./);
    assert.deepEqual(result.calls, []);
  });

  await t.test('grep distinguishes selected lines, no match, invalid regex and unreadable source (0/1/2)', async () => {
    const body = 'unrelated\n中文 火车\n';
    const matched = await f.run(['grep', '-Fn', '火车', 'record:44'], recordHandler(body));
    expectExit(matched, 0);
    assert.equal(matched.stdout, 'record:44:2:中文 火车\n');
    assertOneConnection(matched);
    const absent = await f.run(['grep', '-F', 'not-present', 'record:44'], recordHandler(body));
    expectExit(absent, 1);
    assert.equal(absent.stdout, '');
    const invalid = await f.run(['grep', '[', 'record:44'], () => { throw new Error('invalid regex must not read'); });
    expectExit(invalid, 2);
    assert.match(invalid.stderr, /pattern|bracket|regex/i);
    assert.deepEqual(business(invalid), []);
    const denied = await f.run(['grep', '-F', '火车', 'record:44'], () => ({ $error: {
      code: 'SOURCE_NOT_READY', message: 'Fixture extraction is unavailable', retryable: false,
    } }));
    expectExit(denied, 2);
    assert.match(denied.stderr, /SOURCE_NOT_READY/);
  });

  await t.test('grep supports -e OR -f, UTF-8 BOM, CRLF and quoted pattern-file paths', async () => {
    const file = path.join(f.root, "patterns 中文 空格 ['single'].txt");
    const pathPattern = String.raw`\\?\D:\商店 BA\[1]\排期.md`;
    await writeFile(file, utf8Bom(`beta\r\n${pathPattern}\r\n`));
    const body = `alpha\r\nbeta\r\n${pathPattern}\r\n-leading\r\nother\r\n`;
    const result = await f.run(['grep', '-Fn', '-e', 'alpha', '--file=' + file, '-e', '-leading', 'record:44'], recordHandler(body));
    expectExit(result, 0);
    assert.equal(result.stdout, `record:44:1:alpha\nrecord:44:2:beta\nrecord:44:3:${pathPattern}\nrecord:44:4:-leading\n`);
    assertOneConnection(result);
    const empty = path.join(f.root, 'empty-patterns.txt');
    await writeFile(empty, '');
    const noPatterns = await f.run(['grep', '-F', '-f', empty, 'record:44'], recordHandler(body));
    expectExit(noPatterns, 1);
    assert.equal(noPatterns.stdout, '');
    const blank = path.join(f.root, 'blank-patterns.txt');
    await writeFile(blank, '\r\n');
    const blankPattern = await f.run(['grep', '-F', '-f', blank, 'record:44'], recordHandler('one\ntwo\n'));
    expectExit(blankPattern, 0);
    assert.equal(blankPattern.stdout, 'record:44:one\nrecord:44:two\n');
  });

  await t.test('grep UTF-16 has an actionable diagnostic and stdin patterns are OR-ed', async () => {
    const file = path.join(f.root, 'UTF16 中文.txt');
    await writeFile(file, utf16LE('火车\r\n'));
    const invalid = await f.run(['grep', '-F', '-f', file, 'record:44'], () => { throw new Error('UTF-16 must fail before reading'); });
    expectExit(invalid, 2);
    assert.match(invalid.stderr, /UTF-16/);
    assert.match(invalid.stderr, /UTF-8/);
    assert.equal(invalid.stdout, '');
    assert.deepEqual(business(invalid), []);
    const stdin = await f.run(['grep', '-Fn', '-e', 'alpha', '-f', '-', 'record:44'], recordHandler('alpha\nbeta\nno\n'),
      { stdin: utf8Bom('beta\r\n') });
    expectExit(stdin, 0);
    assert.equal(stdin.stdout, 'record:44:1:alpha\nrecord:44:2:beta\n');
  });

  await t.test('grep combines -Fin and honors --, --regexp=value and leading slashes/dashes', async () => {
    for (const [args, pattern] of [
      [['-Fin', '--', '-MiXeD=开头'], '-mixed=开头'],
      [['-Fnx', '--regexp=/开头/中文'], '/开头/中文'],
      [['-Fnx', '--regexp=--query=字面'], '--query=字面'],
    ]) {
      const result = await f.run(['grep', ...args, 'record:44'], recordHandler(`${pattern}\nnot selected\n`));
      expectExit(result, 0);
      assert.equal(result.stdout, `record:44:1:${pattern}\n`);
    }
    const basic = await f.run(['grep', '-n', 'a+b', 'record:44'], recordHandler('a+b\nab\naaab\n'));
    expectExit(basic, 0);
    assert.equal(basic.stdout, 'record:44:1:a+b\n');
    const extended = await f.run(['grep', '-En', '^a+b$', 'record:44'], recordHandler('a+b\nab\naaab\n'));
    expectExit(extended, 0);
    assert.equal(extended.stdout, 'record:44:2:ab\nrecord:44:3:aaab\n');
  });

  await t.test('grep -q stops before another page and partial File coverage is not a clean miss', async () => {
    const quiet = await f.run(['grep', '-Fq', 'hit', 'record:44'], request => {
      assert.equal(request.method, 'record.get');
      assert.equal(request.params.cursor, undefined);
      return recordPage('hit\n', { complete: false, rangeComplete: false, nextCursor: 'unread-next-page' });
    });
    expectExit(quiet, 0);
    assert.equal(quiet.stdout, '');
    assert.equal(business(quiet).length, 1);
    const partial = await f.run(['grep', '-F', 'missing', 'file:55'], request => {
      assert.equal(request.method, 'source.read');
      assert.equal(request.params.source.object.kind, 'file');
      return { sourceRef: { ...sourceRef, object: { ...object, kind: 'file', id: '55' }, fileVersion: 3 },
        text: 'available only\n', spans: [], nextCursor: null, complete: false, rangeComplete: false,
        extraction: { state: 'partial', reason: 'page_limit', coverage: { complete: false } } };
    });
    expectExit(partial, 2);
    assert.match(partial.stderr, /incomplete|coverage|unread/i);
    assert.doesNotMatch(partial.stderr, /Invalid grep read response|invalid continuation/i);
  });

  await t.test('grep snapshots metadata before body reads and preserves File cursor selection', async () => {
    let metadataComplete = false;
    const inventory = await f.run(['grep', '--kind=record', '-Fn', 'hit'], request => {
      if (request.method === 'record.list') {
        assert.deepEqual(request.params.scope, { kind: 'workspace' });
        assert.equal(request.params.mode, 'metadata');
        const second = request.params.cursor === 'inventory-2';
        if (second) metadataComplete = true;
        return { items: [{ object: { ...object, id: second ? '45' : '44' } }], totalCount: 2,
          hasMore: !second, nextCursor: second ? null : 'inventory-2', staleCount: 0 };
      }
      assert.equal(request.method, 'record.get');
      assert.ok(metadataComplete, 'a legacy body read must not invalidate an unfinished inventory cursor');
      return recordPage(`hit ${request.params.object.id}\n`, {
        sourceRef: { ...sourceRef, object: request.params.object },
      });
    });
    expectExit(inventory, 0);
    assert.deepEqual(business(inventory).map(call => call.method), ['record.list', 'record.list', 'record.get', 'record.get']);
    assert.equal(inventory.stdout, 'record:44:1:hit 44\nrecord:45:1:hit 45\n');
    const fileObject = { ...object, kind: 'file', id: '55' };
    const paged = await f.run(['grep', '-Fn', 'joined line', 'file:55'], request => {
      assert.equal(request.method, 'source.read');
      assert.deepEqual(request.params.source.object, fileObject);
      // source.read cursors bind whether fileVersion was originally supplied.
      // Pin revision while preserving that original selection on continuation.
      assert.ok(request.params.source.fileVersion == null);
      const second = request.params.cursor === 'file-2';
      if (second) assert.equal(request.params.source.revision, revision);
      return { sourceRef: { ...sourceRef, object: fileObject, fileVersion: 3 },
        text: second ? ' line\n' : 'joined', spans: [], nextCursor: second ? null : 'file-2',
        complete: second, rangeComplete: second,
        extraction: { state: 'ready', reason: null, coverage: { complete: true } } };
    });
    expectExit(paged, 0);
    assert.equal(paged.stdout, 'file:55:1:joined line\n');
    assert.equal(business(paged).length, 2);
  });

  const ps = await powershell(f.env);
  await t.test('PowerShell 7 parser preserves literal patterns through native argv and exact-line grep',
    { skip: ps ? false : 'PowerShell 7 unavailable; native-binary base tests still execute' }, async t => {
      t.diagnostic(`Host=${process.platform}; PowerShell=${ps.version.replaceAll('\n', ' / ')}. This is not Windows/PS5.1 certification.`);
      const patterns = [
        '中文 空格 火车', String.raw`\\?\D:\商店 BA\[a]\排期.md`, String.raw`\\server\共享 中文\排期.md`,
        String.raw`\\?\UNC\server\共享\排期.md`, '\\?\\',
        `single'quote double"quote back\`tick`, '$(throw "must not execute") &|;[]{}*?!%#<>=',
        '/开头/中文', '-开头-flag', '--query=保留字面', 'ends-with-backslash\\', '',
        'U2018 中文\u2018单引号', 'U2019 中文\u2019单引号',
        'U201A 中文\u201a单引号', 'U201B 中文\u201b单引号',
        `混合\u2018\u2019\u201a\u201b'引号 ${String.raw`\\?\D:\中文\[排期]`}`,
      ];
      const body = `${patterns.join('\n')}\n`;
      for (const [index, pattern] of patterns.entries()) {
        const result = await f.run(['grep', '-Fxn', '--regexp', pattern, 'record:44'], recordHandler(body), { shell: ps.executable });
        expectExit(result, 0);
        assert.equal(normalizePowerShellNewlines(result.stdout), `record:44:${index + 1}:${pattern}\n`, `literal changed: ${JSON.stringify(pattern)}`);
      }
      const query = `中文 ${String.raw`\\?\D:\a\b`} ' \u2018\u2019\u201a\u201b " \` $() &|;[]{}*?!%#<>= / -`;
      const result = await f.run(['search', '--format=json', `--query=${query}`], request => {
        assert.equal(request.method, 'source.search');
        assert.deepEqual(request.params.scope, { kind: 'workspace' });
        assert.equal(request.params.query, query);
        return { items: [], hasMore: false, nextCursor: null, staleCount: 0 };
      }, { shell: ps.executable });
      expectExit(result, 0);
      assert.equal(JSON.parse(result.stdout).ok, true);
      const file = path.join(f.root, "PS patterns 中文 [\u2018\u2019\u201a\u201b'quoted'].txt");
      await writeFile(file, utf8Bom(`${patterns[1]}\r\n${patterns[3]}\r\n`));
      const fileResult = await f.run(['grep', '-Fxn', `--file=${file}`, 'record:44'], recordHandler(body), { shell: ps.executable });
      expectExit(fileResult, 0);
      assert.equal(normalizePowerShellNewlines(fileResult.stdout), `record:44:2:${patterns[1]}\nrecord:44:4:${patterns[3]}\n`);
    });

  await t.test('record stdout appears before the second page response (actual streaming)', async t => {
    const visible = deferred();
    let firstVisibleMs, secondReleasedMs;
    const started = performance.now();
    let gateTimer;
    const result = await f.run(['record', 'get', '44'], async request => {
      assert.equal(request.method, 'record.get');
      assert.equal(request.params.format, 'markdown', 'default human reads preserve table/Markdown structure');
      if (!request.params.cursor) return recordPage('first-visible-line\n', {
        complete: false, rangeComplete: false, nextCursor: 'record-page-2',
        window: { offset: 1, limit: null, totalLines: 2, startLine: 1, endLine: 1 },
      });
      assert.equal(request.params.cursor, 'record-page-2');
      assert.equal(request.params.revision, revision);
      await Promise.race([visible.promise, new Promise((_, reject) => {
        gateTimer = setTimeout(() => reject(new Error('first page was buffered instead of streamed')), 2500);
      })]).finally(() => clearTimeout(gateTimer));
      secondReleasedMs = performance.now() - started;
      return recordPage('second-page-line\n', {
        window: { offset: 1, limit: null, totalLines: 2, startLine: 2, endLine: 2 } });
    }, { onStdout(stdout, elapsed) {
      if (firstVisibleMs === undefined && stdout.includes('first-visible-line')) { firstVisibleMs = elapsed; visible.resolve(); }
    } });
    expectExit(result, 0);
    assert.ok(firstVisibleMs !== undefined && firstVisibleMs < secondReleasedMs);
    assert.match(result.stdout, /first-visible-line/);
    assert.match(result.stdout, /second-page-line/);
    assert.equal(business(result).length, 2);
    assertOneConnection(result);
    t.diagnostic(`First content ${firstVisibleMs.toFixed(1)}ms; second response released ${secondReleasedMs.toFixed(1)}ms; total ${result.totalMs.toFixed(1)}ms`);
  });

  await t.test('record windows reach the service directly without replaying or slicing the prefix twice', async () => {
    const result = await f.run(['record', 'get', '44', '--format=plain', '--offset=400', '--limit=2'], request => {
      assert.equal(request.method, 'record.get');
      assert.equal(request.params.offset, 400);
      assert.equal(request.params.limit, 2);
      assert.equal(request.params.format, 'text');
      assert.ok(request.params.cursor == null);
      return recordPage('target line\nnext line\n', { format: 'text', complete: false, rangeComplete: true,
        window: { offset: 400, limit: 2, totalLines: 1000, startLine: 400, endLine: 401 } });
    });
    expectExit(result, 0);
    assert.equal(result.stdout, 'target line\nnext line\n');
    assert.equal(business(result).length, 1);
  });

  await t.test('Markdown stdout is exact and metadata goes to stderr; JSON remains one page', async () => {
    const parts = ['  # 发布🚄\n\n```powershell\n', '$x = "\\\\?\\D:\\中文"\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n> 引用\n'];
    const handler = request => {
      assert.equal(request.method, 'record.get');
      assert.equal(request.params.format, 'markdown');
      const second = request.params.cursor === 'markdown-2';
      if (second) assert.equal(request.params.revision, revision);
      return recordPage(parts[second ? 1 : 0], { nextCursor: second ? null : 'markdown-2', complete: second,
        rangeComplete: second, window: { offset: 1, limit: null, totalLines: 12, startLine: second ? 4 : 1, endLine: second ? 12 : 3 } });
    };
    const result = await f.run(['record', 'get', '44', '--format=markdown'], handler);
    expectExit(result, 0);
    assert.equal(result.stdout, parts.join(''));
    assert.match(result.stderr, /Head revision: 7/);
    assert.equal(business(result).length, 2);
    const json = await f.run(['record', 'get', '44', '--json'], request => {
      assert.equal(request.method, 'record.get');
      assert.equal(request.params.format, 'text', 'legacy JSON keeps the original source projection');
      return recordPage('json-first-page', {
        format: 'text', complete: false, rangeComplete: false, nextCursor: 'not-fetched',
      });
    });
    expectExit(json, 0);
    assert.equal(JSON.parse(json.stdout).data.nextCursor, 'not-fetched');
    assert.equal(business(json).length, 1);
  });

  await t.test('search --all follows each cursor once and preserves the original query', async () => {
    const cursors = [null, 'search-2', 'search-3'];
    const result = await f.run(['search', '火车 排期', '--all', '--limit=1', '--kind=record,file'], request => {
      assert.equal(request.method, 'source.search');
      assert.deepEqual(request.params.scope, { kind: 'workspace' });
      assert.equal(request.params.query, '火车 排期');
      assert.equal(request.params.limit, 1);
      assert.deepEqual(request.params.kinds, ['record', 'file']);
      const index = cursors.indexOf(request.params.cursor ?? null);
      assert.notEqual(index, -1);
      const ref = { ...sourceRef, object: { ...object, id: String(44 + index) } };
      return { items: [{ objectKey: `${binding.workspaceId}/workspace/record/${44 + index}`, sourceRef: ref,
        title: `唯一排期${index + 1}`, excerpt: '火车 排期', score: 1, coverage: { complete: true, chars: 10 } }],
        hasMore: index < 2, nextCursor: cursors[index + 1] ?? null, staleCount: 0 };
    });
    expectExit(result, 0);
    assert.deepEqual(business(result).map(call => call.params.cursor ?? null), cursors);
    for (let index = 1; index <= 3; index++) assert.equal(result.stdout.split(`唯一排期${index}`).length - 1, 1);
    assertOneConnection(result);
  });

  await t.test('text edit --dry-run sends exact UTF-8 BOM content and numeric baseline without writes', async () => {
    const before = path.join(f.root, "before 中文 'quote'.md");
    const after = path.join(f.root, 'after 中文.md');
    const oldText = '  # 标题\r\n\r\n旧正文\\?\\D:\\商店 $()\r\n';
    const newText = '  # 标题\r\n\r\n新正文 & | ; [ ] { }\r\n';
    await writeFile(before, utf8Bom(oldText));
    await writeFile(after, utf8Bom(newText));
    const expectedEdits = [
      { args: ['edit', '--before-file', before, '--body-file', after], edit: { kind: 'markdown', beforeMarkdown: oldText, afterMarkdown: newText } },
      { args: ['replace', '--old-text-file', before, '--new-text-file', after], edit: { kind: 'replace', oldText, newText } },
      { args: ['append', '--body-file', after], edit: { kind: 'append', markdown: newText } },
    ];
    for (const { args, edit } of expectedEdits) {
      const result = await f.run(['record', args[0], '44', ...args.slice(1), '--base-revision=7', '--dry-run'], request => {
        assert.equal(request.method, 'record.text.patch.preview');
        assert.deepEqual(request.params.record, object);
        assert.equal(request.params.baseRevision, 7);
        assert.deepEqual(request.params.edit, edit);
        assert.equal(Object.hasOwn(request.params, 'requestId'), false);
        return { dryRun: true, baseRevision: 7, noChange: false };
      });
      expectExit(result, 0);
      assert.equal(JSON.parse(result.stdout).data.dryRun, true);
      assert.deepEqual(business(result).map(call => call.method), ['record.text.patch.preview']);
    }
  });

  // These exercise the compiled CLI's DTO translation, not the native Contact
  // database. Native permission, persistence and CAS tests belong to the backend.
  await t.test('contact search preserves literal queries and zero-based pagination', async () => {
    const query = `中文 ‘’‚‛'" \` $() &|;[]{}*?!%#<>= ${String.raw`\\?\D:\商店 BA`}`;
    for (const args of [
      ['contact', 'search', query, '--limit=3', '--offset=0', '--json'],
      ['contact', 'list', `--query=${query}`, '--limit=3', '--offset=0', '--json'],
      ['contact', 'search', '--limit=3', '--offset=0', '--json', '--', '-中文开头'],
    ]) {
      const result = await f.run(args, request => {
        assert.equal(request.method, args[1] === 'list' ? 'contact.list' : 'contact.search');
        assert.deepEqual(request.params, { query: args.includes('--') ? '-中文开头' : query, limit: 3, offset: 0 });
        return { items: [], totalCount: 0, hasMore: false };
      });
      expectExit(result, 0);
      assert.equal(JSON.parse(result.stdout).ok, true);
      assert.equal(business(result).length, 1);
      assertOneConnection(result);
    }
    const items = [
      { id: 18, name: '张"三', nicknames: '老张\t三哥\n‘’‚‛', email: 'zhang@example.test', employeeId: '工号\\01', department: '' },
      { id: 19, name: '李四', nicknames: '小李', email: 'line\tmail\nnext\rend\\literal',
        employeeId: '员工\t二\n三\r四\\x', department: '研\t发\n部\r门\\研发' },
    ];
    const expected = [
      ['18', String.raw`"张\"三"`, 'zhang@example.test', String.raw`工号\01`, String.raw`"老张\t三哥\n‘’‚‛"`, ''].join('\t'),
      ['19', '"李四"', String.raw`line\tmail\nnext\rend\literal`, String.raw`员工\t二\n三\r四\x`,
        '"小李"', String.raw`研\t发\n部\r门\研发`].join('\t'),
    ].join('\n') + '\n';
    for (const verb of ['search', 'list']) {
      const displayed = await f.run(['contact', verb, '--query', query], request => {
        assert.equal(request.method, `contact.${verb}`);
        assert.deepEqual(request.params, { query });
        return { items, totalCount: 2, hasMore: false };
      });
      expectExit(displayed, 0);
      assert.equal(displayed.stdout, expected, 'names/nicknames stay JSON-quoted; other fields retain backslashes and escape only row/column separators');
      const rows = displayed.stdout.trimEnd().split('\n');
      assert.equal(rows.length, 2);
      // Keep the empty final department column: trim only the output newline.
      for (const row of displayed.stdout.slice(0, -1).split('\n')) assert.equal(row.split('\t').length, 6);
      assert.match(displayed.stderr, /2 of 2 contacts/);
      assert.equal(business(displayed).length, 1);
      assertOneConnection(displayed);
    }
  });

  await t.test('contact add sends supplied fields literally without content scope', async () => {
    const fields = { name: `张‘’‚‛'三`, nicknames: '老张; 张 三', notes: String.raw`中文 \\?\D:\项目 $() &|`,
      email: 'zhang+tag@example.test', employeeId: '工号[01]', role: '', department: '研发 & 产品',
      pinyinFull: 'zhang san', pinyinAbbr: 'zs' };
    const flags = { name: '--name', nicknames: '--nicknames', notes: '--notes', email: '--email',
      employeeId: '--employee-id', role: '--role', department: '--department', pinyinFull: '--pinyin-full', pinyinAbbr: '--pinyin-abbr' };
    const result = await f.run(['contact', 'add', ...Object.entries(fields).map(([key, value]) => `${flags[key]}=${value}`), '--json'], request => {
      assert.equal(request.method, 'contact.create');
      assert.deepEqual(Object.keys(request.params).sort(), ['fields', 'requestId']);
      assert.deepEqual(request.params.fields, fields);
      assert.equal(request.params.requestId, request.requestId);
      return { contact: { id: 18, revision: 1, ...fields }, operation: { requestId: request.requestId, operationId: 'isolated-create' } };
    });
    expectExit(result, 0);
    assert.deepEqual(JSON.parse(result.stdout).data.contact, { id: 18, revision: 1, ...fields });
    assert.equal(business(result).length, 1);
    assertOneConnection(result);
  });

  await t.test('contact update resolves CAS once and sends only supplied fields', async () => {
    const fields = { notes: '新备注 ‘’‚‛ $()', employeeId: '' };
    const result = await f.run(['contact', 'update', '18', '--notes', fields.notes, '--employee-id=', '--json'], request => {
      if (request.method === 'contact.get') {
        assert.deepEqual(request.params, { id: 18 });
        return { id: 18, revision: 9, name: '保持姓名', email: 'keep@example.test', notes: '旧备注', employeeId: '旧工号' };
      }
      assert.equal(request.method, 'contact.update');
      assert.deepEqual(request.params, { id: 18, baseRevision: 9, requestId: request.requestId, fields });
      return { contact: { id: 18, revision: 10, name: '保持姓名', email: 'keep@example.test', ...fields },
        operation: { requestId: request.requestId, operationId: 'isolated-update' } };
    });
    expectExit(result, 0);
    assert.deepEqual(business(result).map(call => call.method), ['contact.get', 'contact.update']);
    assert.equal(business(result)[0].requestId, business(result)[1].requestId);
    assert.equal(JSON.parse(result.stdout).data.contact.revision, 10);
    assertOneConnection(result);
    const explicit = await f.run(['contact', 'update', '--id=18', '--base-revision=10', '--notes=', '--json'], request => {
      assert.equal(request.method, 'contact.update', 'an explicit CAS baseline must not trigger an independent read');
      assert.deepEqual(request.params, { id: 18, baseRevision: 10, requestId: request.requestId, fields: { notes: '' } });
      return { contact: { id: 18, revision: 11, name: '保持姓名', notes: '' }, operation: { requestId: request.requestId } };
    });
    expectExit(explicit, 0);
    assert.equal(business(explicit).length, 1);
  });

  await t.test('PowerShell contact notes-file preserves Chinese, smart quotes, BOM and CRLF',
    { skip: ps ? false : 'PowerShell 7 unavailable; native-binary Contact DTO tests still execute' }, async () => {
      const file = path.join(f.root, "contact notes 中文 [‘’‚‛'quoted'].txt");
      const notes = `中文 ‘’‚‛'" \` $() &|;[]{}*?!%#<>=\r\n${String.raw`\\?\D:\商店 BA\排期`}\r\n`;
      await writeFile(file, utf8Bom(notes));
      const result = await f.run(['contact', 'update', '18', '--notes-file', file, '--json'], request => {
        if (request.method === 'contact.get') {
          assert.deepEqual(request.params, { id: 18 });
          return { id: 18, revision: 12, name: '保持姓名', email: 'keep@example.test' };
        }
        assert.equal(request.method, 'contact.update');
        assert.deepEqual(request.params, { id: 18, baseRevision: 12, requestId: request.requestId, fields: { notes } });
        return { contact: { id: 18, revision: 13, name: '保持姓名', notes }, operation: { requestId: request.requestId } };
      }, { shell: ps.executable });
      expectExit(result, 0);
      assert.equal(JSON.parse(result.stdout).data.contact.notes, notes);
      assert.deepEqual(business(result).map(call => call.method), ['contact.get', 'contact.update']);
      assertOneConnection(result);
    });
});

test('AI workflows use one process and binding per task', async t => {
  const f = await fixture(t);
  const lines = result => result.stdout.trim().split('\n').map(line => JSON.parse(line));
  const page = ({ params }) => {
    const id = params.object.id;
    return recordPage('body ' + id + '\n', { sourceRef: { ...sourceRef, object: { ...object, id } } });
  };
  await t.test('one get for multiple objects, preserving text and order', async () => {
    const result = await f.run(['record', 'get', '44', '45', '--format', 'plain'], page);
    expectExit(result, 0);
    assert.equal(result.stdout, 'body 44\nbody 45\n');
    assertOneConnection(result);
    assert.equal(business(result).length, 2);
    for (const kind of ['file', 'todo', 'contact', 'record']) {
      const read = await f.run([kind, 'get', '-', '--json'], ({ params }) => {
        const id = params.target?.id ?? params.source?.object.id ?? params.object?.id ?? params.id;
        return { id: String(id) };
      }, { stdin: '44\n45\n' });
      expectExit(read, 0);
      assertOneConnection(read);
      assert.deepEqual(lines(read).map(r => r.data.id), ['44', '45']);
    }
    const bad = await f.run(['record', 'get', '44', 'bad'], page);
    expectExit(bad, 2);
    assert.equal(bad.calls.length, 0);
    const partial = await f.run(['record', 'get', '44', '45', '46'], req =>
      req.params.object.id === '45' ? { $error: { code: 'SCOPE_DENIED', message: 'Denied', retryable: false } } : page(req));
    expectExit(partial, 4);
    assert.match(partial.stdout, /body 44/);
    assert.match(partial.stderr, /45/);
    assert.equal(business(partial).length, 2);
  });

  await t.test('inventory follows cursors, prints only IDs and retains filters', async () => {
    const result = await f.run(['record', 'list', '--query', '排期', '--all', '--format', 'ids'], ({params}) => {
      assert.equal(params.titleQuery, '排期');
      assert.equal(params.limit, 50);
      assert.equal(params.budgetChars, 12000);
      const more = !params.cursor;
      return {items:[{object:{...object,id:more?'44':'45'}}],hasMore:more,nextCursor:more?'page2':null};
    });
    expectExit(result, 0);
    assertOneConnection(result);
    assert.equal(result.stdout, '44\n45\n');
    assert.equal(business(result)[1].params.cursor, 'page2');
  });

  await t.test('todo creation and status use stable per-item requests', async () => {
    const created = await f.run(['todo','create','one task','二','--request-id','plan','--json'], req => {
      assert.equal(req.params.requestId, req.requestId);
      return {content:req.params.input.content};
    });
    expectExit(created, 0);
    assertOneConnection(created);
    assert.deepEqual(lines(created).map(r => r.data.content), ['one task','二']);
    assert.deepEqual(business(created).map(c => c.requestId), ['plan:1','plan:2']);
    for (const args of [['A',' '],['A','B','--dry-run'],['A','B','--body-file','-']]) {
      const bad = await f.run(['todo','create',...args,'--request-id','plan'], () => assert.fail());
      expectExit(bad, 2);
      assert.equal(bad.calls.length, 0);
    }
    const receipt = await f.run(['todo', 'create', 'one', '--request-id', 'single'], req => {
      assert.equal(req.requestId, 'single');
      return {operation:{operationId:'op1'},result:{object:{id:'17'}}};
    });
    expectExit(receipt, 0);
    assert.equal(receipt.stdout, 'todo 17 created operationId=op1 requestId=single\n');
    const done = await f.run(['todo','done','12','13','--request-id','close'], req => {
      if (req.method === 'todo.get') return {object:req.params.target,revision:7,snapshot:{
        content:'long task body',status:req.params.target.id === '12'?'unfinished':'finished'}};
      assert.equal(req.method,'todo.update');
      assert.equal(req.params.input.expectedRevision,7);
      assert.deepEqual(req.params.input.changes,[{change:'status',status:'finished'}]);
      return {operation:{operationId:'op12',afterRevision:8},result:{object:req.params.input.target,afterRevision:8}};
    });
    expectExit(done, 0);
    assertOneConnection(done);
    assert.equal(business(done).length,3);
    assert.doesNotMatch(done.stdout,/long task body/);
    assert.match(done.stdout,/op12/);
  });

  await t.test('mixed JSONL preflights the whole input and stops at first runtime failure', async () => {
    const write = {method:'contact.create', params:{requestId:'ada-1',fields:{name:'Ada'}}};
    const read = {method:'contact.search', params:{query:'Ada'}};
    const run = rows => f.run(['batch'], req => req.method === 'contact.create' ? {id:1}
      : {$error:{code:'SCOPE_DENIED',message:'Denied',retryable:false}},
      {stdin:rows.map(r => JSON.stringify(r)).join('\n')});
    for (const row of [write, {method:'contact.get',params:{}}, {method:'shell',params:{}}]) {
      const bad = await run([write,row]);
      expectExit(bad,2);
      assert.equal(bad.calls.length,0);
      assert.match(bad.stderr,/row 2/);
    }
    const oversized = await run(Array(101).fill(read));
    expectExit(oversized, 2);
    assert.deepEqual(oversized.calls, []);
    const result = await run([write,read,read]);
    expectExit(result,4);
    assertOneConnection(result);
    assert.deepEqual(lines(result).map(r=>[r.row,r.ok]),[[1,true],[2,false]]);
    assert.equal(business(result).length,2);
  });
});

test('inline edits and list filters translate to native inputs without scratch files', async t => {
  const f = await fixture(t);
  const run = args => f.run(args, req => req.params);
  const replace = await run(['record','replace','44','--old','项目 A','--new','B','--base-revision','7','--dry-run']);
  expectExit(replace,0);
  assert.deepEqual(JSON.parse(replace.stdout).data.edit,{kind:'replace',oldText:'项目 A',newText:'B'});
  assert.equal(business(replace)[0].method,'record.text.patch.preview');
  const created = await run(['record','create','--title','test','--body','# Title','--dry-run']);
  expectExit(created,0);
  assert.equal(JSON.parse(created.stdout).data.input.markdown,'# Title');
  const filter = await run(['todo','list','--parents-only','--status','unfinished','--tag','重要','--due-to','2027-01-01','--json']);
  expectExit(filter,0);
  assert.deepEqual(JSON.parse(filter.stdout).data, {scope:object.scope,limit:20,cursor:null,budgetChars:4000,
    includeChildren:false,status:'unfinished',tag:'重要',dueTo:'2027-01-01'});
  const sessions = await f.run(['session','list','--all','--format','ids'], () => ({items:[{id:'chat-2'}],hasMore:false}));
  expectExit(sessions,0);
  assert.equal(sessions.stdout,'chat-2\n');
  for (const args of [['record','create','--title','test','--body','x','--body-file','-','--dry-run'],
    ['file','list','--status','finished'],['record','list','--detail','--input-file','-'],
    ['todo','list','--due-from','2027-01-01','--undated'],['session','list','--tag','no']]) {
    const bad = await run(args);
    expectExit(bad,2);
    assert.equal(bad.calls.length,0);
  }
});

test('offline help and validation give short recovery instructions', async t => {
  const f = await fixture(t);
  for (const words of [['todo','done'],['record','get'],['batch'],['todo','create']]) {
    const help = await f.run(['help', ...words]);
    expectExit(help, 0);
    assert.equal(help.stdout, (await f.run([...words, '--help'])).stdout);
    assert.deepEqual(help.calls, []);
  }
  const bad = await f.run(['record','get','bad']);
  expectExit(bad, 2);
  assert.match(bad.stderr, /mind record get --help/);
  assert.ok(bad.stderr.length < 200);
  assert.equal(bad.stdout, '');
});

test('bounded previews use one page per query, window or block', async t => {
  const f = await fixture(t);
  for (const kind of ['record', 'file']) {
    const result = await f.run([kind, 'query', '交付计划'], ({ method, params }) => {
      assert.equal(method, 'source.search');
      assert.deepEqual(params.kinds, [kind]);
      assert.equal(params.query, '交付计划');
      const ref = { ...sourceRef, object: { ...object, kind },
        locator: kind === 'file' ? { kind: 'page', page: 7, start: 1, end: 8 } : null };
      return { items: [{ sourceRef: ref, title: '计划', excerpt: '确认交付计划',
        markdownLine: kind === 'record' ? 901 : undefined }],
        hasMore: true, nextCursor: 'more', staleCount: 0 };
    });
    expectExit(result, 0);
    assert.match(result.stdout, kind === 'record' ? /L901.*确认交付计划/ : /page 7.*确认交付计划/);
    assert.equal(business(result).length, 1);
    assertOneConnection(result);
  }
  const window = await f.run(['record', 'preview', '44', '--line', '901'], ({ method, params }) => {
    assert.equal(method, 'record.get');
    assert.equal(params.offset, 901);
    assert.equal(params.limit, 1);
    assert.equal(params.format, 'markdown');
    assert.equal(params.budgetChars, 2000);
    return recordPage('超长行的开头', { complete: false, rangeComplete: false, nextCursor: 'more',
      window: { offset: 901, limit: 1, totalLines: 5000, startLine: 901, endLine: 901 } });
  });
  expectExit(window, 0);
  assert.match(window.stdout, /901.*超长行的开头/);
  assert.match(window.stderr, /--cursor more/);
  assert.equal(business(window).length, 1);
  const block = await f.run(['record', 'blocks', 'get', '44', 'a'.repeat(32), '--base-revision', '7'], ({ method, params }) => {
    assert.equal(method, 'record.blocks.get');
    assert.deepEqual(params.object, object);
    assert.equal(params.blockId, 'a'.repeat(32));
    assert.equal(params.revision, 7);
    return { items: [], headRevision: 7 };
  });
  expectExit(block, 0);
  assert.equal(business(block).length, 1);
  const file = await f.run(['file', 'preview', '44'], ({ method, params }) => {
    assert.equal(method, 'source.read');
    assert.equal(params.source.object.kind, 'file');
    assert.equal(params.budgetChars, 2000);
    return { sourceRef: { ...sourceRef, object: params.source.object, fileVersion: 3 },
      text: '提取预览', complete: false, rangeComplete: false, nextCursor: 'more', spans: [] };
  });
  expectExit(file, 0);
  assert.match(file.stdout, /提取预览/);
  assert.match(file.stderr, /--cursor more/);
  assert.equal(business(file).length, 1);
});

test('preview grep clips around a UTF-8 hit and stops before later pages or targets', async t => {
  const f = await fixture(t);
  const line = '前'.repeat(280) + '目标' + '后'.repeat(200) + '\n';
  const result = await f.run(['grep', '--preview', '-Fn', '目标', 'record:44', 'record:45'],
    recordHandler(line.repeat(20), { complete: false, rangeComplete: false, nextCursor: 'unused' }));
  expectExit(result, 0);
  assert.equal([...result.stdout].length, 4000);
  assert.match(result.stdout, /^record:44:1:…前+目标后+…/);
  assert.match(result.stderr, /limit reached/);
  assert.equal(result.stderr.match(/line clipped/g)?.length, 1);
  assert.equal(business(result).length, 1);
});

test('history, knowledge and operation shortcuts use registered connection DTOs', async t => {
  const f = await fixture(t);
  const version = 'a'.repeat(32);
  const after = 'b'.repeat(32);
  const hash = 'sha256:' + 'c'.repeat(64);
  const file = { ...object, kind: 'file' };
  for (const [args, method, params] of [
    [['record','versions','list','44','--cursor','9'], 'record.versions.list', { object, cursor: 9 }],
    [['record','versions','get','44',version], 'record.versions.get', { object, versionId: version }],
    [['record','versions','compare','44',version,after], 'record.versions.compare',
      { object, beforeVersionId: version, afterVersionId: after }],
    [['knowledge','search','计划','--limit','3'], 'knowledge.search', { scope: object.scope, query: '计划', limit: 3 }],
    [['knowledge','get','node1'], 'knowledge.get', { scope: object.scope, nodeId: 'node1', view: 'summary' }],
    [['context','overview','get'], 'context.overview.get', { scope: object.scope }],
    [['operation','get',version], 'operation.get', { operationId: version }],
    [['operation','list','--limit','5'], 'operation.list', { scope: object.scope, limit: 5 }],
  ]) {
    const result = await f.run([...args, '--json'], req => req.params);
    expectExit(result, 0);
    assert.deepEqual(business(result).map(call => call.method), [method]);
    assert.deepEqual(JSON.parse(result.stdout).data, params);
  }
  const raw = await f.run(['file','source','read','44','--version','3'], req => {
    assert.deepEqual(req.params.object, file);
    if (req.method === 'file.versions.list') {
      assert.equal(req.params.limit, 1);
      assert.equal(req.params.cursor, 4);
      return { object: file, currentVersionNumber: 999, versions: [{ versionNumber: 3, contentHash: hash }] };
    }
    assert.equal(req.method, 'file.source.read');
    assert.equal(req.params.expectedContentHash, hash);
    assert.equal(req.params.versionNumber, 3);
    return { object: file, versionNumber: 3, contentHash: hash, text: '原文', nextCursor: 'next' };
  });
  expectExit(raw, 0);
  assertOneConnection(raw);
  assert.equal(raw.stdout, '原文');
  assert.match(raw.stderr, /--cursor next/);
  assert.equal(business(raw).length, 2);
});

test('schedule shorthands preflight invalid inputs and stop after a failed task', async t => {
  const f = await fixture(t);
  const create = ['schedule','create','周报','--body','汇总','--start-date','2027-01-01','--time','09:00',
    '--repeat','weeks','--interval','2','--weekdays','1,3','--session-id','chat-4','--request-id','weekly'];
  const saved = await f.run(create, req => ({id:'task', ...req.params.input}));
  expectExit(saved,0);
  assert.equal(JSON.parse(saved.stdout).data.prompt,undefined);
  const full = await f.run([...create,'--json'], req => ({id:'task', ...req.params.input}));
  assert.equal(JSON.parse(full.stdout).data.prompt,'汇总');
  const result = await f.run(create, req => req.params);
  expectExit(result, 0);
  assert.deepEqual(JSON.parse(result.stdout).data, { requestId: 'weekly', input: {
    title: '周报', prompt: '汇总', sessionId: 'chat-4', enabled: true,
    rule: { kind: 'weeks', startDate: '2027-01-01', time: '09:00', interval: 2, weekdays: [1,3] }
  } });
  for (const args of [[...create, '--day-of-month','3'], [...create,'--body-file','-'],
    ['schedule','delete','a','a','--request-id','bad']]) {
    const bad = await f.run(args);
    expectExit(bad, 2);
    assert.equal(bad.calls.length, 0);
  }
  const partial = await f.run(['schedule','run','a','b','c','--request-id','go'], req =>
    req.params.input.id === 'b' ? { $error: { code: 'INVALID_ARGUMENT', message: 'failed', retryable: false } } : {});
  expectExit(partial, 2);
  assertOneConnection(partial);
  assert.deepEqual(business(partial).map(call => call.params.requestId), ['go:1','go:2']);
});

test('batch previews label each object and never follow its continuation', async t => {
  const f = await fixture(t);
  for (const kind of ['record','file']) {
    const pages = await f.run([kind, 'preview', '-'], ({params}) => {
      const ref = { ...sourceRef, object: params.object ?? params.source.object };
      return recordPage('预览' + ref.object.id, { sourceRef: ref, complete: false,
        rangeComplete: false, nextCursor: 'unused' });
    }, { stdin: '44\n45\n' });
    expectExit(pages, 0);
    assertOneConnection(pages);
    assert.equal(business(pages).length, 2);
    assert.ok(pages.stdout.includes(kind + ':44'));
    assert.ok(pages.stdout.includes(kind + ':45'));
    assert.match(pages.stdout, /预览44[\s\S]*预览45/);
    assert.match(pages.stderr, /ID 45: .*--cursor unused/);
  }
});

test('session discovery advertises only supported filters, with a minimal scoped input', async t => {
  const f = await fixture(t);
  const schema = await f.run(['schema','session.list','--json']);
  expectExit(schema, 0);
  const { properties, required } = JSON.parse(schema.stdout).data;
  assert.deepEqual(required, ['scope']);
  assert.ok(!('tag' in properties) && !('tagIds' in properties));
  const minimal = await f.run(['session','list','--input-file','-','--json'], req => {
    assert.deepEqual(req.params, { scope: object.scope });
    return { items: [], totalCount: 0, hasMore: false };
  }, { stdin: JSON.stringify({ scope: object.scope }) });
  expectExit(minimal, 0);
  const invalid = await f.run(['session','list','--input-file','-','--json'], undefined,
    { stdin: JSON.stringify({ scope: object.scope, tagIds: [1] }) });
  expectExit(invalid, 2);
  assert.equal(invalid.calls.length, 0);
});

test('field shortcuts send guarded native mutations without JSON files', async t => {
  const f = await fixture(t);
  const id = 'a'.repeat(32), hash = 'sha256:' + 'f'.repeat(64);
  const cas = ['--expected-version','4','--expected-hash',hash];
  const call = async (args, method) => {
    const r = await f.run([...args, '--request-id','mut','--json'], req => req.params);
    expectExit(r, 0);
    assert.deepEqual(business(r).map(req => req.method), [method]);
    return JSON.parse(r.stdout).data;
  };
  const file = await call(['file','patch','44','--old','旧','--new','新','--old','a','--new','b',...cas], 'file.patch');
  assert.equal(file.input.expectedContentHash, hash);
  assert.deepEqual(file.input.edits.map(e => [e.oldText,e.newText]), [['旧','新'],['a','b']]);
  const restored = await call(['file','restore','44','19',...cas], 'file.version.restore');
  assert.equal(restored.input.versionId, '19');
  assert.equal(restored.input.expectedVersionNumber, 4);
  const undo = await call(['operation','undo',id,'--base-revision','7'], 'operation.undo');
  assert.deepEqual(undo.input, { operationId: id, expectedHeadRevision: 7 });
  const recover = await call(['operation','restore-created',id,'--base-revision','8'], 'operation.restore_created');
  assert.deepEqual(recover.input, { creationOperationId: id, expectedWithdrawalRevision: 8 });
  const record = await call(['record','restore','44',id,'--base-revision','9'], 'record.restore');
  assert.equal(record.input.target.recordId, 44);
  assert.equal(record.input.versionId, id);
  const created = await call(['record','create','--title','Notes','--body','Hello','--tag-ids','4,7','--code-language','rust'], 'record.create');
  assert.deepEqual(created.input.tagIds, [4,7]);
  assert.equal(created.input.codeLanguage,'rust');
  const block = await f.run(['record','patch','44','--replace-block',id,'--body','新段落','--base-revision','7','--dry-run'], req => {
    if (req.method === 'record.blocks.get') return {record:object,headRevision:7,items:[
      {node:{attrs:{blockId:id}},tree:[{blockId:id,blockHash:hash}]}]};
    return req.params;
  });
  expectExit(block,0);
  assertOneConnection(block);
  assert.deepEqual(business(block).map(r=>r.method), ['record.blocks.get','record.patch.preview']);
  const patch = JSON.parse(block.stdout).data;
  assert.equal(patch.requestId,undefined);
  assert.equal(patch.operations[0].expectedBlockHash,hash);
  assert.equal(patch.operations[0].block.content[0].text,'新段落');
});

test('schedule updates keep session, prompt and recurrence when omitted', async t => {
  const f = await fixture(t);
  const rule = {kind:'weeks',weekdays:[1,3],interval:2,startDate:'2027-01-01',time:'09:00'};
  const tasks = ['a','b'].map(id=>({id, sessionId:'original',title:id,prompt:'keep',enabled:true,rule,nextRunAt:'server-only'}));
  const handler = req => req.method === 'schedule.list' ? tasks : {id:req.params.input.id,...req.params.input.task};
  for (const [args,changes] of [
    [['schedule','pause','a','b'], {enabled:false}],
    [['schedule','update','a','--time','12:34','--title','new'], {title:'new',rule:{...rule,time:'12:34'}}],
    [['schedule','update','a','--repeat','monthly','--day-of-month','30'],{rule:{kind:'monthly',dayOfMonth:30,startDate:'2027-01-01',time:'09:00'}}]
  ]) {
    const r = await f.run([...args,'--request-id','schedule'],handler);
    expectExit(r,0);
    assertOneConnection(r);
    assert.deepEqual(business(r).map(c=>c.method), ['schedule.list',...Array(args[1]==='pause'?2:1).fill('schedule.update')]);
    for (const {params:{input}} of business(r).slice(1)) assert.deepEqual(input.task,
      {title:input.id,prompt:'keep',sessionId:'original',enabled:true,rule,...changes});
  }
  const bad = await f.run(['schedule','pause','a','unknown','--request-id','bad'],handler);
  assert.notEqual(bad.code,0);
  assert.deepEqual(business(bad).map(c=>c.method),['schedule.list']);
});

test('command batch reuses a binding, preserves literal argv and stops at the failed command', async t => {
  const f = await fixture(t);
  const args = ['batch','--','todo','list','--json','::','record','create','--title','x','--body=::','--request-id','create','--json'];
  const ok = await f.run(args, req => req.params);
  expectExit(ok,0);
  assertOneConnection(ok);
  assert.deepEqual(business(ok).map(c=>c.method), ['todo.list','record.create']);
  assert.equal(ok.stdout.trim().split('\n').map(JSON.parse)[1].data.input.markdown,'::');
  const failure = await f.run([...args,'::','file','list'], req => req.method === 'todo.list'
    ? req.params : {$error:{code:'INVALID_ARGUMENT',message:'reject',retryable:false}});
  assert.notEqual(failure.code,0);
  assert.match(failure.stderr,/Stopped at command 2 of 3/);
  assert.deepEqual(business(failure).map(c=>c.method), ['todo.list','record.create']);
  for (const tail of [[],['batch','--','help'],['todo','create','x','--request-id=create'],['file','list','--connection','other']]) {
    const bad = await f.run([...args,'::',...tail]);
    expectExit(bad,2);
    assert.equal(bad.calls.length,0);
  }
});

test('todo fields preserve child state, batch CAS revisions and avoid redundant reads', async t => {
  const f = await fixture(t);
  const child = {id:8,content:'old',progressDate:'2026-10-08',dueDate:'2026-10-09',status:'unfinished'};
  const reply = ({method,params}) => method==='todo.get'
    ? {object:params.target,revision:7,snapshot:{children:[child]}}
    : {result:{object:params.input.target??{id:'44'},snapshot:{content:'large'.repeat(5000)}},operation:{operationId:'op',afterRevision:8}};
  const run = async args=>{
    const r=await f.run(['todo',...args,'--request-id','todo-change'],reply);
    expectExit(r,0);
    assertOneConnection(r);
    assert.ok(r.stdout.length<250 && !r.stdout.includes('large'));
    return business(r);
  };
  const [created] = await run(['create','plan','--tag-ids','1,2','--add-child','A','--add-child','B','--child-progress-date','2026-12-23']);
  assert.deepEqual(created.params.input.tagIds,[1,2]);
  assert.deepEqual(created.params.input.children,['A','B'].map(content=>({content,progressDate:'2026-12-23',dueDate:null})));
  const explicit = await run(['update','44','--base-revision','6','--body','revised','--clear-tags','--clear-due']);
  assert.deepEqual(explicit.map(r=>r.method),['todo.update']);
  assert.equal(explicit[0].params.input.expectedRevision,6);
  assert.deepEqual(explicit[0].params.input.changes,[{change:'content',content:'revised'},{change:'deadline',dueDate:null},{change:'tags',tagIds:[]}]);
  const edit = await run(['update','44','--edit-child','8','--child-status','finished']);
  assert.deepEqual(edit[1].params.input.changes,[{change:'child_update',childId:8,content:child.content,progressDate:child.progressDate,dueDate:child.dueDate,status:'finished'}]);
  const multiple = await run(['update','44','45','--status','finished','--due-date','2026-12-23']);
  assert.deepEqual(multiple.map(c=>c.method),['todo.get','todo.get','todo.update','todo.update']);
  assert.deepEqual(multiple.slice(2).map(c=>[c.params.requestId,c.params.input.expectedRevision]),[['todo-change:todo:44',7],['todo-change:todo:45',7]]);
  for(const options of [['--due-date','2026-02-30'],['--clear-tags','--tag-ids','1'],['--body','a','--body-file','-'],['--status','bad']]){
    const bad=await f.run(['todo','update','44',...options,'--request-id','bad']);
    expectExit(bad,2);
    assert.equal(bad.calls.length,0);
  }
});

test('selected sources, history, ranges, tag IDs and knowledge views reach native reads', async t => {
  const f = await fixture(t);
  const read=async args=>{
    const r=await f.run([...args,'--json'],req=>({sourceRef:{...sourceRef,...req.params.source},text:'test',items:[]}));
    expectExit(r,0);
    return business(r)[0].params;
  };
  const search=await read(['search','term','--include-history','--select','record:44,file:9']);
  assert.equal(search.includeHistory,true);
  assert.deepEqual(search.selected,[object,{...object,kind:'file',id:'9'}]);
  for(const kind of ['todo','file','record']) assert.deepEqual((await read([kind,'list','--tag-ids','1,3'])).tagIds,[1,3]);
  const file=await read(['file','preview','44','--version','3','--page','2:10:18']);
  assert.equal(file.source.fileVersion,3);
  assert.deepEqual(file.selection.locator,{kind:'page',page:2,start:10,end:18});
  const block='a'.repeat(32);
  const record=await read(['source','read','--kind','record','--id','44','--version','5','--block',block]);
  assert.equal(record.source.recordVersion,5);
  assert.equal(record.selection.blockId,block);
  const time=await read(['source','read','--kind','transcript','--id','44','--time-ms','0:3000']);
  assert.deepEqual(time.selection.locator,{kind:'time',startMs:0,endMs:3000});
  const summary=await read(['source','read','--kind','session_summary','--id','chat-name']);
  assert.equal(summary.source.object.id,'chat-name');
  const knowledge=await read(['knowledge','get','node','--version','4','--sections','one,two']);
  assert.equal(knowledge.view,'content');
  assert.deepEqual(knowledge.sectionIds,['one','two']);
  assert.deepEqual((await read(['knowledge','search','term','--kind','topic,decision'])).kinds,['topic','decision']);
  const overview=await read(['context','overview','get','--sections','profile,actions','--item-ids','a,b','--version','5']);
  assert.deepEqual(overview.sections,['profile','actions']);
  assert.deepEqual(overview.itemIds,['a','b']);
  assert.equal(overview.version,5);
});

test('staged files, repeated block deletes and legacy patch input keep distinct contracts', async t => {
  const f = await fixture(t);
  const stage = 'a'.repeat(32), next='b'.repeat(32);
  const cas = ['--expected-version','3','--expected-hash',revision];
  const run=async args=>{
    const r=await f.run([...args,'--json','--request-id','stage'],req=>req.params);
    expectExit(r,0);
    return business(r).at(-1);
  };
  assert.deepEqual((await run(['file','content','status',stage])).params,{stagedContentId:stage});
  const created = await run(['file','create','--name','file.txt','--staged-id',stage]);
  assert.deepEqual(created.params.input,{safeName:'file.txt',stagedContentId:stage,projectId:null});
  const updated = await run(['file','update','44','--staged-id',stage,...cas]);
  assert.equal(updated.params.input.stagedContentId,stage);
  assert.equal(updated.params.input.expectedContentHash,revision);
  const patch=await f.run(['record','patch','44','--delete-block',stage,'--delete-block',next,'--base-revision','7','--dry-run'],
    ({method,params})=>method==='record.blocks.get' ? {headRevision:7,record:object,items:[
      {node:{attrs:{blockId:params.blockId}},tree:[{blockId:params.blockId,blockHash:revision}]}]}:params);
  expectExit(patch,0);
  assert.deepEqual(business(patch).at(-1).params.operations.map(op=>op.blockId),[stage,next]);
  const legacy={requestId:'raw',input:{expectedRevision:3,target:{...object,kind:'todo'},changes:[{change:'status',status:'finished'}]}};
  const dto=await f.run(['todo','update','--patch-file','-','--json'],req=>req.params,{stdin:JSON.stringify(legacy)});
  expectExit(dto,0);
  assert.deepEqual(business(dto)[0].params,legacy);
  const mixed=await f.run(['todo','update','--patch-file','-','--clear-due'],undefined,{stdin:JSON.stringify(legacy)});
  expectExit(mixed,2);
  assert.equal(mixed.calls.length,0);
});

test('mixed patches combine Markdown, literal edits and copied blocks in one native request', async t => {
  const f = await fixture(t);
  const a = 'a'.repeat(32), b = 'b'.repeat(32);
  const args = ['record','patch','44','--base-revision','7','--replace-block',a,'--body','first','--block-hash',revision,
    '--then','--append-block','--markdown-file','-','--then','--insert-after',b,'--copy-block','45:'+a,'--request-id','mix-1'];
  const r = await f.run(args, ({method,params}) => {
    if (method === 'record.markdown.blocks') {
      assert.deepEqual(params,{scope:object.scope,markdown:'# Heading'});
      return {blocks:[{type:'heading',attrs:{level:1},content:[{type:'text',text:'Heading'}]}]};
    }
    if (method === 'record.blocks.get') {
      assert.equal(params.object.id,'45');
      return {record:params.object,headRevision:2,items:[{node:{type:'blockquote',attrs:{blockId:a},content:[{type:'paragraph',attrs:{blockId:b}}]}}]};
    }
    return {ok:true};
  }, {stdin:'# Heading'});
  expectExit(r,0);
  assertOneConnection(r);
  assert.deepEqual(business(r).map(x=>x.method),['record.markdown.blocks','record.blocks.get','record.patch']);
  const patch = business(r).at(-1).params;
  assert.equal(patch.baseRevision,7);
  assert.equal(patch.requestId,'mix-1');
  assert.deepEqual(patch.operations.map(x=>x.op),['replace','append','insert_after']);
  assert.equal(patch.operations[1].blocks[0].attrs.level,1);
  assert.ok(!JSON.stringify(patch.operations[2].blocks).includes('blockId'));
  const attached = await f.run(['record','patch','44','--base-revision=7','--append-block','--body=--then','--then','--insert-after='+b,'--block-type=heading','--heading-level=3','--body=Title','--dry-run'], req=>req.params);
  expectExit(attached,0);
  assert.equal(business(attached)[0].params.operations[1].blocks[0].attrs.level,3);
  const first=['record','patch','44' ,'--base-revision','7','--dry-run','--replace-block',a,'--block-hash',revision,'--body','one','--then'];
  for(const bad of [
    [...first,'--delete-block',a,'--block-hash',revision],
    [...first,'--append-block','--parent-block='+a,'--body','two'],
    [...first,'--append-block','--body','two','--body-file','-'],
    [...first,'--append-block','--body','two','--base-revision=9'],
    [...first,'--append-block','--base-revision','9','--body','two'],
    [...first,'--append-block','--markdown','two','--markdown-file','-'],
    ['record','patch','44','--base-revision','7','--dry-run','--append-block','--body-file','-','--then','--append-block','--markdown-file','-'],
  ]) {
    const failed=await f.run(bad);
    expectExit(failed,2);
    assert.equal(business(failed).length,0);
  }
});

test('schedule preview, receipt and doctor use read-only requests with trusted session context', async t=>{
  const f=await fixture(t);
  const list=await f.run(['schedule','list'],()=>[{title:'Morning',prompt:'private task text'}]);
  expectExit(list,0);
  assert.ok(list.stdout.includes('Morning') && !list.stdout.includes('private task text'));
  const rule={startDate:'2027-01-01',time:'09:00',kind:'weekdays'};
  const preview=await f.run(['schedule','preview','--start-date',rule.startDate,'--time',rule.time,'--repeat',rule.kind,'--json'], req=>req.params);
  expectExit(preview,0);
  assert.deepEqual(business(preview).map(c=>[c.method,c.params]),[['schedule.preview',{rule}]]);
  const receipt=await f.run(['schedule','receipt','create-1','--json'],req=>req.params);
  expectExit(receipt,0);
  assert.deepEqual(business(receipt).map(c=>[c.method,c.params]),[['schedule.receipt',{requestId:'create-1'}]]);
  const invalid=await f.run(['schedule','preview','--time','09:00','--repeat','days','--request-id','bad']);
  expectExit(invalid,2);
  assert.equal(invalid.calls.length,0);
  for(const currentSession of [null,{sessionId:'checked',scope:{kind:'project',projectId:7}}]){
    const status=await f.run(['doctor','--json'],()=>({binding,authorization:{workspaceContent:true},currentSession}));
    expectExit(status,0);
    assert.deepEqual(JSON.parse(status.stdout).data.currentSession,currentSession);
  }
});
