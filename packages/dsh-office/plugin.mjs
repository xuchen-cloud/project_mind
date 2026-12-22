import { createRequire } from 'node:module';
import { normalizeDirectory } from '../dsh-assistant/scripts/context-directory.mjs';
import { buildWorkbook } from './excel.mjs';

// Use the exact tool service loaded by the sibling Harness, not a second DSH.
const { defineTool } = createRequire(new URL('../dsh-assistant/package.json', import.meta.url))('@deepseek-ai/dsh-tools');

async function owner(ctx, exec) {
  const session = exec.agent?.session;
  if (!session?.id) throw new Error('Excel requires an active Session');
  const context = await ctx.mindContexts.forSession(session.id, exec.signal);
  exec.signal.throwIfAborted();
  const policy = ctx.get('sandboxPolicy')?.resolve({ session });
  if (!['workspace-write', 'danger-full-access'].includes(policy?.mode)) throw new Error('当前会话为只读，不能修改 Excel');
  if (normalizeDirectory(policy.workspaceRoot) !== normalizeDirectory(context.directory)) {
    throw new Error('Excel policy belongs to another context');
  }
  return context;
}

const cellDescription = '零基绝对坐标。每格提供 row、column、kind。number 或 string 传 value，formula 传以 = 开头的 formula，blank 不传值。';

// Opt-in, private working copies only. The trusted host resolves selections and
// owns the output sink. The model never supplies the path, baseline or interpreter.
export function installExcelTools(ctx, { python, getSelection, publish }) {
  const tools = [
    {
      name: 'dsh_excel_create',
      description: '用 Python 新建简单 Excel 工作副本，复算并生成 PDF 校样。未保存到项目。',
      parameters: { sheets: { type: 'array', required: true, items: { type: 'json' },
        description: '工作表数组，每张表含 name 和 cells。' + cellDescription } },
    },
    {
      name: 'dsh_excel_edit',
      description: '按用户提供的固定选区修改 Excel 副本，复算并生成 PDF 校样。未覆盖原文件。',
      parameters: {
        selection_id: { type: 'string', required: true },
        cells: { type: 'array', required: true, items: { type: 'json' }, description: cellDescription },
      },
    },
  ];
  for (const tool of tools) {
    const dispose = ctx.tools.register(defineTool({
      ...tool,
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        const context = await owner(ctx, exec);
        const target = { sessionId: exec.agent.session.id, directory: context.directory, requestId: String(exec.callId),
          selectionId: args.selection_id, signal: exec.signal };
        const editing = tool.name === 'dsh_excel_edit';
        const source = editing ? await getSelection(target) : undefined;
        const request = editing ? { operation: 'edit', selection: source.selection, cells: args.cells }
          : { operation: 'create', sheets: args.sheets };
        const { workbook, pdf, preview, formulas, pageCount, missingFonts } =
          await buildWorkbook({ python, request, source, signal: exec.signal });
        const current = await owner(ctx, exec);
        if (context.kind !== current.kind || context.id !== current.id || context.directory !== current.directory) {
          throw new Error('Excel scope changed');
        }
        await publish({ ...target, expectedHash: source?.hash, workbook, pdf, preview });
        // Editing a rectangle does not grant read access to unrelated formula values.
        const summary = { saved: false, formulaCount: formulas.length, pageCount, missingFonts };
        return editing ? summary : { ...summary, formulas: formulas.slice(0, 32) };
      },
      presentCall: () => ({ card: 'generic', kind: 'write', title: '生成 Excel 工作副本和校样' }),
    }));
    ctx.effect(() => dispose);
  }
}
