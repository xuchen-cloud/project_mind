import { DiagramFrame } from '../../adapters/DiagramFrame'
import { useDiagramTheme } from '../../adapters/diagramTheme'
import { renderSafeDiagram as renderDiagram } from '../../adapters/diagramPreviewSafety'
import { useEffect, useRef, useState } from 'react'
import { NodeViewContent, NodeViewWrapper } from '@tiptap/react'
import type { NodeViewProps } from '@tiptap/react'
import { Dropdown } from '../../adapters/ui'
import { t } from '../i18n/locale'
import { DIAGRAM_LANGUAGES, diagramLanguage } from './diagrams'
import type { DiagramLanguage, DiagramResult } from './diagrams'

const LANGUAGES = [
  'plaintext',
  'bash',
  'c',
  'cpp',
  'csharp',
  'css',
  'diff',
  'dockerfile',
  'go',
  'graphql',
  'html',
  'java',
  'javascript',
  'json',
  'kotlin',
  'lua',
  'markdown',
  'objectivec',
  'php',
  'python',
  'r',
  'ruby',
  'rust',
  'scala',
  'scss',
  'sql',
  'swift',
  'typescript',
  'xml',
  'yaml',
  ...DIAGRAM_LANGUAGES,
].sort()

const RERENDER_DEBOUNCE_MS = 300

export function CodeBlockView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const theme = useDiagramTheme()
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const copyTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const language = String(node.attrs.language ?? '') || 'plaintext'
  const diagramLang = diagramLanguage(language)
  const source = node.textContent

  const [rendered, setRendered] = useState<{
    language: DiagramLanguage
    source: string
    theme: string
    result: DiagramResult
  } | null>(null)
  // a result for another language is stale the moment the fence is relabelled
  const diagram = rendered && rendered.language === diagramLang && rendered.source === source && rendered.theme === theme ? rendered.result : null
  const hasDiagramRef = useRef(false)
  hasDiagramRef.current = rendered !== null
  const [caretInside, setCaretInside] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!diagramLang) return
    const update = () => {
      const pos = getPos()
      if (pos === undefined) return
      // size from the live document: the `node` prop lags one render behind a paste/IME commit
      const current = editor.state.doc.nodeAt(pos)
      if (!current) return
      const { from, to } = editor.state.selection
      setCaretInside(editor.isEditable && editor.isFocused && from >= pos && to <= pos + current.nodeSize)
    }
    update()
    editor.on('selectionUpdate', update)
    editor.on('focus', update)
    return () => {
      editor.off('selectionUpdate', update)
      editor.off('focus', update)
    }
  }, [editor, getPos, diagramLang])

  useEffect(() => {
    if (!diagramLang || !source.trim()) {
      setRendered(null)
      return
    }
    let cancelled = false
    // first paint right away, then debounce while the user types
    const delay = hasDiagramRef.current ? RERENDER_DEBOUNCE_MS : 0
    const timer = window.setTimeout(() => {
      void renderDiagram(diagramLang, source, theme).then((result) => {
        if (!cancelled) setRendered({ language: diagramLang, source, theme, result })
      })
    }, delay)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [diagramLang, source, theme])

  const copy = () => {
    setCopyError('')
    void navigator.clipboard
      .writeText(node.textContent)
      .then(() => {
        if (!mountedRef.current) return
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
        setCopied(true)
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null
          setCopied(false)
        }, 1500)
      })
      .catch((error) => { if (mountedRef.current) setCopyError(String(error)) })
  }

  const editSource = () => {
    const pos = getPos()
    if (pos === undefined) return
    setCaretInside(true)
    if (!editor.isEditable) return
    editor
      .chain()
      .focus()
      .setTextSelection(pos + node.nodeSize - 1)
      .run()
  }

  const hasPicture = diagram?.ok === true
  const showSource = !hasPicture || caretInside
  const error = diagram && !diagram.ok && source.trim() ? diagram.error : null

  const className = [
    'md-codeblock',
    diagramLang && 'md-diagram',
    !showSource && 'md-diagram-collapsed',
  ]
    .filter(Boolean)
    .join(' ')

  const languagePicker = (
    <Dropdown
      className="md-codeblock-lang"
      value={LANGUAGES.includes(language) ? language : 'plaintext'}
      disabled={!editor.isEditable}
      options={LANGUAGES.map((lang) => ({ value: lang, label: lang }))}
      onPick={(lang) => updateAttributes({ language: lang === 'plaintext' ? null : lang })}
    />
  )

  return (
    <NodeViewWrapper className={className} data-diagram={hasPicture ? 'rendered' : undefined}>
      {showSource && <div className="md-codeblock-bar" contentEditable={false}>
        {languagePicker}
        <button
          type="button"
          className="md-codeblock-copy"
          onClick={copy}
          aria-live="polite"
          aria-label={copied ? t('codeCopied') : t('codeCopy')}
        >
          {copied ? t('codeCopied') : t('codeCopy')}
        </button>
        {hasPicture && <button type="button" onClick={() => setCaretInside(false)}>预览图表</button>}
      </div>}
      {copyError && <span role="alert">{copyError}</span>}
      <pre>
        <NodeViewContent<'code'> as="code" />
      </pre>
      {error && (
        <div role="alert" className="md-diagram-error" contentEditable={false}>
          {t('mermaidError')}: {error}
        </div>
      )}
      {diagram?.ok && (
        <DiagramFrame svg={diagram.svg} source={source}
          languagePicker={!showSource && languagePicker} onSource={showSource ? undefined : editSource}>
          <div
            className="md-diagram-preview"
            contentEditable={false}
            onClick={editSource}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                editSource()
              }
            }}
            aria-label="编辑图表源码" role="button"
            tabIndex={0}
            dangerouslySetInnerHTML={{ __html: diagram.svg }}
          />
        </DiagramFrame>
      )}
    </NodeViewWrapper>
  )
}
