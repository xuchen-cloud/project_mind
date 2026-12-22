import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { recalculateAndProof } from './libreoffice.mjs';

const worker = path.join(import.meta.dirname, 'python', 'worker.py');

async function runPython(python, cwd, request, signal) {
  const payload = JSON.stringify(request);
  if (Buffer.byteLength(payload) > 128000) throw new Error('Excel request exceeds 128000 bytes');
  signal.throwIfAborted();
  const env = { HOME: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd };
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
  const child = spawn(python, ['-I', '-B', '-X', 'utf8', worker], { cwd, env, windowsHide: true });
  const stop = () => child.kill('SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  try {
    // Wait for close even on abort. The private directory must outlive the worker.
    const { code, stdout } = await new Promise((resolve, reject) => {
      let failure;
      const output = [];
      let bytes = 0;
      child.on('error', error => { failure = error; });
      child.stdin.on('error', error => { failure ??= error; });
      child.stderr.resume();
      child.stdout.on('data', data => {
        bytes += data.length;
        if (bytes <= 1024 * 1024) output.push(data);
        else {
          failure = new Error('Excel worker response exceeds 1 MiB');
          stop();
        }
      });
      child.on('close', code => {
        if (signal.aborted) reject(signal.reason);
        else if (failure) reject(failure);
        else resolve({ code, stdout: Buffer.concat(output).toString('utf8') });
      });
      child.stdin.end(payload);
    });
    if (!stdout) throw new Error('Excel worker unavailable. Check the Python environment and Office requirements.');
    const result = JSON.parse(stdout);
    if (code !== 0 || !result.ok) throw new Error(result.error ?? 'Excel worker failed');
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

// No user path enters this pipeline. Return only the verified working copy.
export async function buildWorkbook({ python, request, source, signal }) {
  if (!python || !path.isAbsolute(python)) throw new Error('Provide an absolute path to the Office Python executable');
  const deadline = AbortSignal.timeout(90_000);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  cancel.throwIfAborted();
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-excel-'));
  try {
    if (request.operation === 'edit') {
      if (!Buffer.isBuffer(source?.bytes) || source.bytes.length > 8_000_000) throw new Error('Invalid Excel snapshot');
      const bytes = Buffer.from(source.bytes);
      if (createHash('sha256').update(bytes).digest('hex') !== source.hash) throw new Error('Excel version changed');
      await writeFile(path.join(directory, 'input.xlsx'), bytes, { mode: 0o600, flag: 'wx', signal: cancel });
    }
    await runPython(python, directory, request, cancel);
    const proof = await recalculateAndProof(directory, cancel);
    const { formulas } = await runPython(python, directory, { operation: 'verify' }, cancel);
    const [workbook, pdf, preview] = await Promise.all(['recalculated.xlsx', 'proof.pdf', 'preview/page-0001.png']
      .map(file => readFile(path.join(directory, file), { signal: cancel })));
    return { workbook, pdf, preview, formulas, ...proof };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
