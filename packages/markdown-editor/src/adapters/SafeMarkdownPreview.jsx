import { useMemo } from 'react';
import {
  FenceCodeBlock, FenceMathBlock, MarkdownDelegateProvider, MarkdownText,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import '@project-mind/dsh-ui/styles/scoped.css';
import { diagramLanguage } from '../genoffice/editor/diagrams';
import { PreviewDiagram } from './PreviewDiagram';

const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' };

// Only customize diagram fences. The renderer owns parsing, references and
// navigation, so editor code need not walk or clone its internal React tree.
function renderCode({ lang, code, streaming }) {
  if (lang === 'math') return <FenceMathBlock code={code} />;
  const fallback = <FenceCodeBlock lang={lang} code={code} streaming={streaming} labels={labels.code} />;
  const language = diagramLanguage(lang);
  return language ? <PreviewDiagram language={language} source={code} fallback={fallback} /> : fallback;
}

export function SafeMarkdownPreview({ text, resources }) {
  const pathImages = useMemo(() => ({ resolve: path => resources[path] }), [resources]);
  return (
    <div className="dsh-ui-host">
      <MarkdownDelegateProvider renderCode={renderCode}>
        <MarkdownText text={text} labels={labels} pathImages={pathImages} />
      </MarkdownDelegateProvider>
    </div>
  );
}
