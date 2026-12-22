import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, lstat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { recalculateAndProof } from './libreoffice.mjs';

async function job(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'mind-office-proof-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
function workbook(directory) {
  // Independent synthetic OOXML producer: Python stdlib only, no app renderer.
  execFileSync(process.env.DSH_OFFICE_PYTHON, ['-c', `import zipfile,sys
files={
'[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
'_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Proof" sheetId="1" r:id="r1"/></sheets></workbook>',
'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
'xl/worksheets/sheet1.xml':'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>2</v></c><c r="B1"><v>3</v></c><c r="C1"><f>SUM(A1:B1)</f><v>999</v></c></row></sheetData></worksheet>'}
with zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED) as z:
 for name,data in files.items(): z.writestr(name,data)
`, path.join(directory, 'candidate.xlsx')]);
}

test('real Kit refreshes cached formulas and produces PDF and first PDF page PNG', { timeout: 70_000 }, async t => {
  const directory = await job(t); workbook(directory);
  const original = await readFile(path.join(directory, 'candidate.xlsx'));
  const result = await recalculateAndProof(directory);
  assert.ok(result.pageCount >= 1); assert.ok(Array.isArray(result.missingFonts));
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(await readFile(path.join(directory, 'candidate.xlsx')), original);
  assert.equal((await readFile(path.join(directory, 'proof.pdf'))).subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual((await readFile(path.join(directory, 'preview/page-0001.png'))).subarray(0, 8), Buffer.from([137,80,78,71,13,10,26,10]));
  const value = execFileSync(process.env.DSH_OFFICE_PYTHON, ['-c', `import zipfile,xml.etree.ElementTree as E,sys
with zipfile.ZipFile(sys.argv[1]) as z:
 root=E.fromstring(z.read('xl/worksheets/sheet1.xml')); ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
 print(root.find('.//s:c[@r="C1"]/s:v',ns).text)
`, path.join(directory, 'recalculated.xlsx')], { encoding: 'utf8' });
  assert.equal(Number(value.trim()), 5);
});

test('boundary rejects arbitrary, linked and oversized inputs and preserves existing outputs', async t => {
  await assert.rejects(recalculateAndProof('relative'), /Absolute/);
  const directory = await job(t);
  await writeFile(path.join(directory, 'other.xlsx'), 'test');
  await symlink('other.xlsx', path.join(directory, 'candidate.xlsx'));
  await assert.rejects(recalculateAndProof(directory), /Regular candidate/);
  await rm(path.join(directory, 'candidate.xlsx'));
  await writeFile(path.join(directory, 'candidate.xlsx'), Buffer.alloc(16 * 1024 * 1024 + 1));
  await assert.rejects(recalculateAndProof(directory), /budget/);
  workbook(directory); await writeFile(path.join(directory, 'proof.pdf'), 'keep');
  await assert.rejects(recalculateAndProof(directory), /fresh/);
  assert.equal(await readFile(path.join(directory, 'proof.pdf'), 'utf8'), 'keep');
});

test('pre-cancelled and active cancelled jobs preserve reason and remove generated outputs', { timeout: 70_000 }, async t => {
  const directory = await job(t); workbook(directory);
  const reason = new Error('stop proof');
  await assert.rejects(recalculateAndProof(directory, AbortSignal.abort(reason)), error => error === reason);
  const controller = new AbortController();
  const pending = recalculateAndProof(directory, controller.signal);
  setTimeout(() => controller.abort(reason), 50);
  await assert.rejects(pending, error => error === reason);
  for (const file of ['recalculated.xlsx', 'proof.pdf', 'preview']) await assert.rejects(lstat(path.join(directory, file)), { code: 'ENOENT' });
});

test('invalid workbook fails without leaving partial proof files', { timeout: 70_000 }, async t => {
  const directory = await job(t);
  await writeFile(path.join(directory, 'candidate.xlsx'), 'not an OOXML archive');
  await assert.rejects(recalculateAndProof(directory));
  for (const file of ['recalculated.xlsx', 'proof.pdf', 'preview']) await assert.rejects(lstat(path.join(directory, file)), { code: 'ENOENT' });
});
