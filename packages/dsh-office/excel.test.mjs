import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildWorkbook } from './excel.mjs';

const python = process.env.DSH_OFFICE_PYTHON;
const bytes = Buffer.from('a changed version');
const cells = [{ row: 0, column: 0, kind: 'number', value: 3 }];
const create = { operation: 'create', sheets: [{ name: 'Sheet', cells }] };

test('edits are tied to the exact bytes captured by the selection owner', async () => {
  const hash = createHash('sha256').update('different').digest('hex');
  await assert.rejects(buildWorkbook({ python, request: { operation: 'edit', cells }, source: { bytes, hash } }), /version changed/);
});

test('stopping a job before it starts produces no candidate', async () => {
  const signal = AbortSignal.abort(new Error('Stop Excel'));
  await assert.rejects(buildWorkbook({ python, request: create, signal }), /Stop Excel/);
});

test('invalid changes fail before calling LibreOffice', async () => {
  const request = { operation: 'create', sheets: [{ name: 'Sheet', cells: [...cells, ...cells] }] };
  await assert.rejects(buildWorkbook({ python, request }), /Duplicate cell/);
});

test('the child process can only be the host-selected absolute Python executable', async () => {
  await assert.rejects(buildWorkbook({ python: 'python', request: create }), /absolute/);
});
