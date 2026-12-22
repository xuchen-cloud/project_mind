import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { launch, waitFor } from '../dsh-assistant/test/fixtures/launch-runtime.mjs';
import { startLocalProvider } from '../dsh-assistant/test/fixtures/local-provider.mjs';

const require = createRequire(new URL('../dsh-assistant/package.json', import.meta.url));
const WebSocket = require('ws');
const plugin = new URL('./plugin.mjs', import.meta.url).href;
const python = process.env.DSH_OFFICE_PYTHON;

async function follow(runtime, sessionId) {
  const socket = new WebSocket(`${runtime.origin.replace('http:', 'ws:')}/api/remote.mux`, { headers: runtime.headers });
  const events = [];
  let failure;
  socket.on('error', error => { failure = error; });
  socket.on('message', bytes => {
    const frame = JSON.parse(bytes.toString());
    if (frame.type === 'error') failure = new Error(JSON.stringify(frame.error));
    if (frame.type === 'item' && frame.streamId === 'office') {
      if (frame.value.type === 'event') events.push(frame.value.event);
      if (frame.value.type === 'snapshot') events.push(...frame.value.records.map(record => record.event));
    }
  });
  await waitFor(() => { if (failure) throw failure; return socket.readyState === WebSocket.OPEN; }, 'Office mux connection');
  socket.send(JSON.stringify({ type: 'open', streamId: 'office', endpoint: 'session/follow', payload: {
    args: { request: { address: { kind: 'session', sessionId }, assistantStream: true, maxMessages: 100 } },
  } }));
  return { events, check() { if (failure) throw failure; }, close() { socket.terminate(); } };
}

for (const mode of ['workspace-write', 'read-only']) test(`opt-in Excel tools execute in a real DSH Session (${mode})`, { timeout: 120000 }, async t => {
  assert.ok(python && path.isAbsolute(python), 'Set DSH_OFFICE_PYTHON to Python with pinned Office requirements installed');
  const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'mind-excel-session-')));
  const directory = path.join(temporary, 'project'); await mkdir(directory);
  const trace = path.join(temporary, 'published.jsonl');
  const frozenHash = path.join(temporary, 'selection-sha256');
  const sessionPath = path.join(temporary, 'session-id');
  const workbookPath = path.join(temporary, 'workbook.xlsx');
  const pdfPath = path.join(temporary, 'workbook.pdf');
  const shim = path.join(temporary, 'office-plugin.mjs');
  const patch = path.join(temporary, 'office.patch.yml');
  const bodies = [];
  const provider = await startLocalProvider({ onSyntheticRequest: body => bodies.push(body) });
  let runtime, stream;
  t.after(async () => {
    stream?.close();
    try { await runtime?.stop(); } finally { await provider.close(); await rm(temporary, { recursive: true, force: true }); }
  });
  await writeFile(trace, '');
  await writeFile(shim, `import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { installExcelTools } from ${JSON.stringify(plugin)};
export const name = 'test-office';
export const inject = ['tools'];
export function apply(ctx) {
 return installExcelTools(ctx, {
  python: ${JSON.stringify(python)},
  async getSelection({ sessionId, directory, selectionId }) {
   if (selectionId !== 'sales-selection') throw new Error('Unknown frozen selection');
   if (sessionId !== await readFile(${JSON.stringify(sessionPath)}, 'utf8') || directory !== ${JSON.stringify(directory)}) throw new Error('Foreign selection');
   const bytes = await readFile(${JSON.stringify(workbookPath)});
   return { bytes, hash: await readFile(${JSON.stringify(frozenHash)}, 'utf8'), selection: {
    sheetId: 'sheet1', sheetName: '销售', coordinates: 'absolute-zero-based',
    range: { startRow: 2, endRow: 2, startColumn: 1, endColumn: 1 }, cells: [{ row: 2, column: 1, value: 74.5 }]
   } };
  },
  async publish({ sessionId, directory, requestId, selectionId, expectedHash, workbook, pdf, preview }) {
   if (sessionId !== await readFile(${JSON.stringify(sessionPath)}, 'utf8') || directory !== ${JSON.stringify(directory)} || !requestId) throw new Error('Invalid fixture publication identity');
   if (selectionId !== undefined) {
    if (selectionId !== 'sales-selection') throw new Error('Wrong frozen selection');
    const current = await readFile(${JSON.stringify(workbookPath)});
    if (createHash('sha256').update(current).digest('hex') !== expectedHash) throw new Error('Fixture workbook changed');
   }
   if (!Buffer.isBuffer(workbook) || !Buffer.isBuffer(pdf) || !Buffer.isBuffer(preview) || preview.length === 0) throw new Error('Expected real Office buffers');
   const receipt = ${JSON.stringify(temporary)} + '/receipt-' + requestId;
   await writeFile(receipt + '.xlsx', workbook, { flag: 'wx' });
   await writeFile(receipt + '.pdf', pdf, { flag: 'wx' });
   await writeFile(receipt + '.png', preview, { flag: 'wx' });
   await writeFile(${JSON.stringify(workbookPath)}, workbook);
   await writeFile(${JSON.stringify(pdfPath)}, pdf);
   await appendFile(${JSON.stringify(trace)}, JSON.stringify({ sessionId, directory, requestId, selectionId, receipt, workbookBytes: workbook.length, pdfBytes: pdf.length, preview: preview != null }) + '\\n');
  }
 });
}
`);
  await writeFile(patch, `- id: sandbox-policy\n  config:\n    mode: ${mode}\n- insert:\n    - id: test-office\n      name: ${JSON.stringify(shim)}\n`);
  runtime = await launch(path.join(temporary, 'data'), patch,
    { name: 'Synthetic Excel provider', modelId: 'local-test-model', baseUrl: provider.url, apiKey: 'local-integration-key', supportsImage: false },
    { id: 336, name: 'Excel Session fixture', directory });
  const { sessionId } = await runtime.rpc('session/create', {});
  await writeFile(sessionPath, sessionId);
  await runtime.rpc('session/rename', { sessionId, title: 'Excel execution fixture' });
  stream = await follow(runtime, sessionId);
  const invoke = async (name, args) => {
    const callId = randomUUID();
    const before = stream.events.length;
    provider.enqueueResponse({ chunks: [''], toolCalls: [{ index: 0, id: callId, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    await runtime.rpc('session/prompt', { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: `Execute synthetic ${name}` }] });
    await waitFor(() => { stream.check(); return stream.events.slice(before).find(event => event.type === 'turn/end'); }, `${name} completion`, 60000);
    const result = stream.events.slice(before).find(event => event.type === 'tool/result' && event.data.message.source.callId === callId);
    assert.ok(result, runtime.diagnostics());
    const message = bodies.flatMap(body => body.messages).find(message => message.role === 'tool' && message.tool_call_id === callId);
    assert.ok(message, 'real provider receives the tool result');
    return result.data.message;
  };
  const created = await invoke('dsh_excel_create', { sheets: [
    { name: '销售', cells: [
      { row: 0, column: 0, kind: 'string', value: '项目' },
      { row: 0, column: 1, kind: 'string', value: '金额' },
      { row: 1, column: 0, kind: 'string', value: '合同' },
      { row: 1, column: 1, kind: 'number', value: 125.5 },
      { row: 2, column: 0, kind: 'string', value: '许可' },
      { row: 2, column: 1, kind: 'number', value: 74.5 },
    ] },
    { name: '汇总', cells: [{ row: 0, column: 0, kind: 'formula', formula: "=SUM('销售'!B2:B3)" }] },
  ] });
  if (mode === 'read-only') {
    assert.equal(created.isError, true);
    assert.match(JSON.stringify(created.content), /只读|read-only/);
    const deniedEdit = await invoke('dsh_excel_edit', { selection_id: 'sales-selection', cells: [{ row: 2, column: 1, kind: 'number', value: 124.5 }] });
    assert.equal(deniedEdit.isError, true);
    assert.match(JSON.stringify(deniedEdit.content), /只读|read-only/);
    assert.equal(await readFile(trace, 'utf8'), '', 'read-only Session must never publish');
    return;
  }
  assert.equal(created.isError, false, JSON.stringify(created));
  const creation = JSON.parse(created.content.map(block => block.text ?? '').join(''));
  assert.equal(creation.saved, false, 'private fixture sink does not publish a Mind file');
  assert.ok(creation.formulas.some(formula => formula.value === 200), JSON.stringify(creation));
  const beforeBytes = await readFile(workbookPath);
  await writeFile(frozenHash, createHash('sha256').update(beforeBytes).digest('hex'));
  const outside = await invoke('dsh_excel_edit', { selection_id: 'sales-selection', cells: [{ row: 1, column: 1, kind: 'number', value: 0 }] });
  assert.equal(outside.isError, true);
  assert.match(JSON.stringify(outside.content), /outside selection/);
  assert.deepEqual(await readFile(workbookPath), beforeBytes);
  const edited = await invoke('dsh_excel_edit', { selection_id: 'sales-selection', cells: [{ row: 2, column: 1, kind: 'number', value: 124.5 }] });
  assert.equal(edited.isError, false, JSON.stringify(edited));
  const edit = JSON.parse(edited.content.map(block => block.text ?? '').join(''));
  assert.equal(edit.formulaCount, 1);
  assert.equal(Object.hasOwn(edit, 'formulas'), false, 'edit result does not disclose unselected sheet formulas');
  const { stdout } = await promisify(execFile)(python, ['-I', '-B', '-X', 'utf8', '-c', "import sys,json,openpyxl; book=openpyxl.load_workbook(sys.argv[1],data_only=True); print(json.dumps(book['汇总']['A1'].value)); book.close()", workbookPath]);
  assert.equal(JSON.parse(stdout), 250, 'saved working copy contains recalculated cross-sheet SUM cache');
  assert.notDeepEqual(await readFile(workbookPath), beforeBytes);
  assert.equal((await readFile(pdfPath)).subarray(0, 5).toString(), '%PDF-');
  const stale = await invoke('dsh_excel_edit', { selection_id: 'sales-selection', cells: [{ row: 2, column: 1, kind: 'number', value: 500 }] });
  assert.equal(stale.isError, true);
  assert.match(JSON.stringify(stale.content), /version changed/);
  const published = (await readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(published.length, 2);
  assert.deepEqual(published.map(row => row.selectionId), [undefined, 'sales-selection']);
  assert.notEqual(published[0].receipt, published[1].receipt);
  for (const row of published) {
    assert.equal((await readFile(row.receipt + '.pdf')).subarray(0, 5).toString(), '%PDF-');
    assert.ok((await readFile(row.receipt + '.xlsx')).length > 0);
    assert.ok((await readFile(row.receipt + '.png')).length > 0);
    assert.equal(row.sessionId, sessionId); assert.equal(row.directory, directory);
    assert.ok(row.requestId); assert.ok(row.workbookBytes > 0 && row.pdfBytes > 0 && row.preview);
  }
  // Keep an optional, inspectable copy of this synthetic run. Never reuse an output directory.
  const example = process.env.DSH_OFFICE_EXAMPLE_DIR;
  if (example) {
    await mkdir(example, { mode: 0o700 });
    for (const row of published) {
      for (const ext of ['xlsx', 'pdf', 'png']) {
        const filename = (row.selectionId ? 'edited' : 'created') + '.' + ext;
        await writeFile(path.join(example, filename), await readFile(row.receipt + '.' + ext), { flag: 'wx' });
      }
    }
  }
});
