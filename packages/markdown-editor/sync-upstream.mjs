import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
const root = path.dirname(fileURLToPath(import.meta.url));
const lock = JSON.parse(await readFile(path.join(root,'source-lock.json'),'utf8'));
const check = process.argv.includes('--check');
const source = process.argv.find((arg,index)=>index>1 && !arg.startsWith('--'));
for (const entry of lock.files) {
  const file = path.join(root,'upstream',entry.path);
  const bytes=await readFile(source?path.join(source,entry.path):file);
  if (createHash('sha256').update(bytes).digest('hex')!==entry.sha256) throw Error(`Upstream mismatch: ${entry.path}`);
  if (source && !check) { await mkdir(path.dirname(file),{recursive:true}); await writeFile(file,bytes); }
  if (entry.path.startsWith('packages/agent-core/src/')) {
    const output=path.join(root,'src/agent-core',path.basename(entry.path));
    if(check){if(await readFile(output,'utf8')!==bytes.toString())throw Error('Agent core drift');}
    else{await mkdir(path.dirname(output),{recursive:true});await writeFile(output,bytes);}
    continue;
  }
  if(entry.path==='packages/ui/src/find-text.ts'){
    const output=path.join(root,'src/adapters/find-text.ts');
    if(check){if(await readFile(output,'utf8')!==bytes.toString())throw Error('Find helper drift');}
    else await writeFile(output,bytes);
    continue;
  }
  if(entry.path==='apps/markdown/src/shared/export-image-mime.ts'){
    const output=path.join(root,'src/genoffice/shared/export-image-mime.ts');
    if(check){if(await readFile(output,'utf8')!==bytes.toString())throw Error('Image MIME helper drift');}
    else{await mkdir(path.dirname(output),{recursive:true});await writeFile(output,bytes);}
    continue;
  }
  if (entry.referenceOnly || !entry.path.startsWith('apps/markdown/src/renderer/')) continue;
  let content=bytes.toString();
  const relative=entry.path.slice('apps/markdown/src/renderer/'.length);
  const output=path.join(root,'src/genoffice',relative);
  // #308: retain the pinned source for provenance, but do not ship WaveDrom.
  if(relative==='editor/wavedrom.ts'||relative==='types/wavedrom.d.ts'){
    if(check){if(existsSync(output))throw Error('Removed WaveDrom renderer must not be generated');}
    else await rm(output,{force:true});
    continue;
  }
  const adapterPath=path.relative(path.dirname(output),path.join(root,'src/adapters/ui')).replaceAll(path.sep,'/');
  const imagePath=path.relative(path.dirname(output),path.join(root,'src/adapters/localImage')).replaceAll(path.sep,'/');
  content=content.replaceAll("'@genoffice/ui'", `'${adapterPath}'`).replaceAll("'./localImage'", `'${imagePath}'`);
  if(relative==='export/exportImage.ts')content=content.replace("import type { NewImage } from '@genoffice/docx-engine'", "import type { ExportImage as NewImage } from '../../export/upstream-docx.mjs'").replace("import type { ImageData } from '../../shared/ipc'", 'type ImageData = { base64: string; mime: string }').replace("'../../shared/export-image-mime'", "'../shared/export-image-mime'");
  if(relative==='export/printHtml.ts')content=content.replaceAll("ul[data-type='taskList']", "ul:has(> li[data-checked])");
  if(relative==='components/SlashMenu.tsx'){
    content="import { ScrollMenu } from '../../adapters/ui'\n"+content.replace('useImperativeHandle, useState', 'useImperativeHandle, useRef, useState');
    content=content.replace('  const count =', "  const menuElement=useRef<HTMLDivElement>(null)\n  useEffect(()=>{menuElement.current?.querySelector('.slash-item.active')?.scrollIntoView({block:'nearest'})},[index])\n  const count =");
    content=content.replace('      className="slash-menu"', '      ref={menuElement}\n      className="slash-menu"').replace('      {state.items.length', '      <ScrollMenu>{state.items.length').replace('      )}\n    </div>', '      )}</ScrollMenu>\n    </div>');
  }
  if(relative==='editor/ops.ts')content=content.replace('nodes.at(-1)!','nodes[nodes.length-1]!').replace('// a caret inside a list item inserts after that item, not after the whole list\n    liftFromList(exec)', '// Insert after the containing top-level block; inserting must never unlist existing content.');
  if(relative==='editor/mermaid.ts') content="export { MERMAID_LANGUAGE, MERMAID_TEMPLATE, loadMermaid, renderMermaid } from '../../adapters/mermaidRenderer'\n";
  if(relative==='editor/slashCommand.ts')content=content.replace("import { WAVEDROM_TEMPLATE } from './wavedrom'\n",'').replace(/\n    \{\n      id: 'waveform',[\s\S]*?\n    \},/u,'');
  if(relative==='i18n/strings.ts')content=content.replace(/^    insertWaveform:.*\n/gmu,'');
  if(relative==='editor/redact.ts')content=content.replaceAll("'@genoffice/agent-core/","'../../agent-core/");
  if(relative==='components/icons.tsx')content=content.replace(/export \{[\s\S]*?\} from '\.\.\/\.\.\/\.\.\/\.\.\/docs\/src\/renderer\/components\/icons'\n/, '');
  if(relative==='source/plain-find.ts')content=content.replace('    replaceOne(index, replacement) {','    replaceOne(index, replacement) {\n      if(view.state.readOnly)return').replace('    replaceAll(replacement) {','    replaceAll(replacement) {\n      if(view.state.readOnly)return');
  if (relative==='editor/diagrams.ts') content=content.replace('source: string): Promise<DiagramResult>', "source: string, theme: 'light' | 'dark' = 'light'): Promise<DiagramResult>").replace('renderMermaid(source)', 'renderMermaid(source, theme)');
  if (relative==='editor/diagrams.ts') content=content.replace("import { WAVEDROM_LANGUAGE, renderWavedrom } from './wavedrom'\n",'').replace('[MERMAID_LANGUAGE, WAVEDROM_LANGUAGE]','[MERMAID_LANGUAGE]').replace('renderDiagram(language:', 'renderDiagram(_language:').replace('language === WAVEDROM_LANGUAGE ? renderWavedrom(source) : ', '');
  if (relative==='editor/diagrams.ts') content=content.replace("import type { NewImage } from '@genoffice/docx-engine'", "type NewImage = { base64: string; mime: string; widthPx: number; heightPx: number; align: string }");
  if (relative==='editor/CodeBlockView.tsx') {
    content="import { renderSafeDiagram as renderDiagram } from '../../adapters/diagramPreviewSafety'\n"+content.replace('DIAGRAM_LANGUAGES, diagramLanguage, renderDiagram', 'DIAGRAM_LANGUAGES, diagramLanguage');
    content=content.replace(".catch(() => {})", ".catch((error) => { if (mountedRef.current) setCopyError(String(error)) })");
    content=content.replace("const [copied, setCopied] = useState(false)", "const [copied, setCopied] = useState(false)\n  const [copyError, setCopyError] = useState('')");
    content=content.replace('<pre>', '{copyError && <span role="alert">{copyError}</span>}\n      <pre>');
    content="import { useDiagramTheme } from '../../adapters/diagramTheme'\n"+content;
    content=content.replace("  const [copied", "  const theme = useDiagramTheme()\n  const [copied");
    content=content.replace('    language: DiagramLanguage\n', "    language: DiagramLanguage\n    source: string\n    theme: string\n");
    content=content.replace('rendered.language === diagramLang ?', 'rendered.language === diagramLang && rendered.source === source && rendered.theme === theme ?');
    content=content.replace('hasDiagramRef.current = diagram !== null', 'hasDiagramRef.current = rendered !== null');
    content=content.replace('renderDiagram(diagramLang, source)', 'renderDiagram(diagramLang, source, theme)');
    content=content.replace('setRendered({ language: diagramLang, result })', 'setRendered({ language: diagramLang, source, theme, result })');
    content=content.replace('[diagramLang, source]', '[diagramLang, source, theme]');
    content=content.replace('className="md-diagram-error"', 'role="alert" className="md-diagram-error"');
    content=content.replace('role="button"', 'aria-label="编辑图表源码" role="button"');
    // Tiptap initializes its selection in the first block even without focus.
    content=content.replace('setCaretInside(from >= pos', 'setCaretInside(editor.isEditable && editor.isFocused && from >= pos');
    content=content.replace("editor.on('selectionUpdate', update)", "editor.on('selectionUpdate', update)\n    editor.on('focus', update)");
    content=content.replace("editor.off('selectionUpdate', update)", "editor.off('selectionUpdate', update)\n      editor.off('focus', update)");
    // Reuse the editor's language picker without displaying the normal
    // code toolbar when the diagram is collapsed.
    const picker = content.match(/        <Dropdown\n[\s\S]*?\n        \/>/)?.[0];
    if (!picker) throw Error('Code block language picker changed upstream');
    content=content.replace(picker,'        {languagePicker}');
    content=content.replace('  return (\n    <NodeViewWrapper', `  const languagePicker = (
${picker.replace(/^    /gm, '')}
  )

  return (
    <NodeViewWrapper`);
    content=content.replace('      <div className="md-codeblock-bar"', '      {showSource && <div className="md-codeblock-bar"');
    content=content.replace('      </div>\n      {copyError', '        {hasPicture && <button type="button" onClick={() => setCaretInside(false)}>预览图表</button>}\n      </div>}\n      {copyError');
    content=content.replace('if (pos === undefined || !editor.isEditable) return', 'if (pos === undefined) return\n    setCaretInside(true)\n    if (!editor.isEditable) return');
    content=content.replace('  const copy = () => {', "  const copy = () => {\n    setCopyError('')");
    content="import { DiagramFrame } from '../../adapters/DiagramFrame'\n"+content;
    content=content.replace(/      \{diagram\?\.ok && \(\n(        <div\n[\s\S]*?\n        \/>)/, (_, preview) => `      {diagram?.ok && (
        <DiagramFrame svg={diagram.svg} source={source}
          languagePicker={!showSource && languagePicker} onSource={showSource ? undefined : editSource}>
${preview.replace(/^/gm, '  ')}
        </DiagramFrame>`);
  }
  if(relative==='editor/blockKeymap.ts')content=content.replace('  addKeyboardShortcuts() {','  addKeyboardShortcuts() {').replace('return {\n', 'const editable = (run: () => boolean) => () => this.editor.isEditable && run()\n    return {\n').replaceAll("() => uiOp(this.editor, { op: 'duplicateBlocks', target: 'selection' })","editable(() => uiOp(this.editor, { op: 'duplicateBlocks', target: 'selection' }))").replace("() => uiOp(this.editor, { op: 'deleteBlocks', target: 'selection' })","editable(() => uiOp(this.editor, { op: 'deleteBlocks', target: 'selection' }))").replace('() => moveSelectedBlocks(this.editor, -1)','editable(() => moveSelectedBlocks(this.editor, -1))').replace('() => moveSelectedBlocks(this.editor, 1)','editable(() => moveSelectedBlocks(this.editor, 1))').replace("'Mod-k': () => {","'Mod-k': () => {\n        if(!this.editor.isEditable)return false");
  if (relative==='editor/mathEdit.ts') {
    content=content.replace('el: HTMLElement; dispose: () => void', 'el: HTMLElement; dispose: () => void; editor: Editor');
    content=content.replace('  activePop = { el: pop, dispose: close }', '  activePop = { el: pop, dispose: close, editor }');
    content=content.replace('export function openMathEditor', 'export function closeMathEditor(editor: Editor): void { if(activePop?.editor===editor)closeActive() }\n\nexport function openMathEditor');
    content=content.replace('  closeActive()\n', '  if (!editor.isEditable) return\n  closeActive()\n');
    content=content.replace('if (transaction.docChanged) close()', 'if (!editor.isEditable || transaction.docChanged) close()');
    content=content.replace("del.addEventListener('click', () => {", "del.addEventListener('click', () => {\n      if (!editor.isEditable || editor.isDestroyed) return close()");
    content=content.replace('    const latex = input.value.trim()\n    if (pos', '    if (!editor.isEditable || editor.isDestroyed) return close()\n    const latex = input.value.trim()\n    if (pos');
    content=content.replace("  editor.on('transaction', onTransaction)", "  editor.on('transaction', onTransaction)\n  editor.on('destroy', closeActive)");
    content=content.replace("    editor.off('transaction', onTransaction)", "    editor.off('transaction', onTransaction)\n    editor.off('destroy', closeActive)");
  }
  if(relative==='editor/blockDragHandle.ts')content=content.replace('Math.max(0, (blockRect.left - containerRect.left) / scale - 52)','((blockRect.left - containerRect.left) / scale - 52)');
  if(relative==='editor/blockDragHandle.ts')content=content.replace('const onDragStart = (event: DragEvent) => {','const onDragStart = (event: DragEvent) => {\n        if(!view.editable){event.preventDefault();return}').replace('const onPlusClick = () => {','const onPlusClick = () => {\n        if(!view.editable)return').replace('const menuAction = (run: () => void) => () => {','const menuAction = (run: () => void) => () => {\n        if(!view.editable)return').replace('const onGripClick = () => {','const onGripClick = () => {\n        if(!view.editable)return').replace('update(_view, prevState) {','update(_view, prevState) {\n          if(!view.editable){hideHandle();hideMenu();return}');
  if (relative==='editor/blockDragHandle.ts') content=content.replace("menu.className = 'md-block-menu'", "menu.className = 'md-block-menu context-menu__panel'").replace('`md-block-menu-item${item.danger', '`md-block-menu-item context-menu__item${item.danger');
  if (check) { if(await readFile(output,'utf8')!==content) throw Error(`Generated adapter drift: ${relative}`); }
  else { await mkdir(path.dirname(output),{recursive:true}); await writeFile(output,content); }
}
console.log(`Verified ${lock.files.length} fixed-source files${check?' and generated adapters':''}.`);
