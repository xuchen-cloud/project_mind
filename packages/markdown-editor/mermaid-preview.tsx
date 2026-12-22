// Isolated browser acceptance fixture. No native app or user workspace is opened.
import '@fontsource/work-sans/400.css';
import '@fontsource/work-sans/500.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { MarkdownEditor } from '../../src/components/markdown/MarkdownEditor';
import { buildRichEditorExtensions } from '../../src/components/rich-editor/extensions';
import { flowchart, sequence, gantt, fenced, longFlow } from './tests/fixtures/mermaid';
import '../../src/styles/app.css';

function RecordFixture() {
  const editor = useEditor({ editorProps: { attributes: { class: 'rich-editor__surface' } }, extensions: buildRichEditorExtensions('记录图表'), content: {
    type: 'doc', content: [flowchart, longFlow, sequence, gantt].flatMap(text => [
      { type: 'codeBlock', attrs: { language: 'mermaid', languageExplicit: true }, content: [{ type: 'text', text }] },
      { type: 'paragraph' },
    ]),
  } });
  return <section><h2>Note</h2><button onClick={() => { if (editor) { const html = editor.getHTML(); editor.commands.setContent(html); } }}>保存并重开 Record</button><div className="rich-editor__content"><EditorContent editor={editor} /></div></section>;
}
function Fixture() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [value, setValue] = useState([flowchart, longFlow, sequence, gantt].map(fenced).join('\n\n'));
  const [printed, setPrinted] = useState('');
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return <main style={{ padding: 28, background: theme === 'dark' ? '#202124' : '#fbfbfa', color: theme === 'dark' ? '#eeece6' : '#37352f', minHeight: '100vh' }}>
    <h1>Mermaid · 记录与材料</h1>
    <button onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>切换为{theme === 'light' ? '深色' : '浅色'}</button>
    <div data-ready="true" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 28 }}>
      <RecordFixture />
      <section><h2>Markdown</h2><div style={{ height: 1650 }}><MarkdownEditor value={value} onChange={setValue} documentKey="acceptance" initialView={{ mode: 'preview' }} onPrint={async document => { setPrinted(document.html); }} /></div></section>
    </div>
    <output data-print-html={printed} />
    <style>{`html,body,#root{height:auto;min-height:100%;overflow:auto}h1{font-size:24px}h2{font-size:17px;margin:16px 0}main > button,section > button{padding:6px 12px;border:1px solid #98958c;border-radius:4px;cursor:pointer}pre{white-space:pre-wrap}.mind-markdown{color:#37352f}`}</style>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
