import { lstat, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { createConverter } from '@deepseek-ai/libreoffice-kit';

// This development worker accepts only a host-owned, unique private job directory.
// Neither workbook nor output paths are supplied by the model.
export async function recalculateAndProof(directory, signal) {
  signal?.throwIfAborted();
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('Absolute job directory required');
  const root = await realpath(directory);
  if (!(await lstat(directory)).isDirectory() || (await lstat(directory)).isSymbolicLink()) throw new Error('Regular job directory required');
  const inputPath = path.join(root, 'candidate.xlsx');
  const input = await lstat(inputPath);
  if (!input.isFile() || input.isSymbolicLink()) throw new Error('Regular candidate.xlsx required');
  if (input.size > 16 * 1024 * 1024) throw new Error('candidate.xlsx exceeds 16 MiB budget');
  const recalculated = path.join(root, 'recalculated.xlsx');
  const pdf = path.join(root, 'proof.pdf');
  const preview = path.join(root, 'preview');
  for (const output of [recalculated, pdf, preview]) {
    try { await lstat(output); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    throw new Error('Proof outputs must be fresh');
  }
  const deadline = AbortSignal.timeout(60_000);
  const cancellation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let converter;
  try {
    converter = await createConverter({ timeoutMs: 30_000, maxInputBytes: 16 * 1024 * 1024,
      maxOutputBytes: 32 * 1024 * 1024, maxArchiveEntries: 10_000,
      maxUncompressedBytes: 128 * 1024 * 1024, maxImageResolution: 144,
      maxLoadedFontBytes: 128 * 1024 * 1024, maxFontFiles: 5_000,
      fontMetadataCacheDirectory: false });
    cancellation.throwIfAborted();
    const recalc = await converter.recalculate({ inputPath, outputPath: recalculated }, cancellation);
    const proof = await converter.render({ inputPath: recalculated, outputPath: pdf }, cancellation);
    const images = await converter.renderImages({ inputPath: pdf, outputDir: preview,
      pages: [1], dpi: 96, maxPages: 1, maxPixels: 4_194_304, maxDimension: 4096 }, cancellation);
    return { pageCount: proof.pageCount,
      missingFonts: [...new Set([...recalc.missingFonts, ...proof.missingFonts, ...images.missingFonts])] };
  } catch (error) {
    await converter?.dispose();
    converter = undefined;
    await Promise.all([recalculated, pdf, preview].map(output => rm(output, { recursive: true, force: true })));
    throw error;
  } finally {
    await converter?.dispose();
  }
}
