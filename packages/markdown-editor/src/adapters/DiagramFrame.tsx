import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { bindDiagramCopy } from './diagramCopyMenu';
import { openDiagramViewer } from './diagramViewer';

interface DiagramFrameProps {
  svg: string;
  source: string;
  languagePicker?: ReactNode;
  onSource?: () => void;
  children: ReactNode;
}

export function DiagramFrame({ svg, source, languagePicker, onSource, children }: DiagramFrameProps) {
  const close = useRef<(() => void) | undefined>(undefined);
  const copy = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const disposeCopy = bindDiagramCopy(copy.current!, source, svg);
    return () => {
      disposeCopy();
      close.current?.();
      close.current = undefined;
    };
  }, [source, svg]);
  return <div className="pm-diagram-frame" contentEditable={false}>
    {children}
    <div className="pm-diagram-tools" role="group" aria-label="图表操作"
      onMouseDown={event => {
        // WebKit otherwise focuses the editable parent before button click.
        if (event.target instanceof HTMLButtonElement) event.preventDefault();
      }}>
      {languagePicker}
      <button type="button" ref={copy} className="pm-diagram-copy">复制</button>
      {onSource && <button type="button" onClick={onSource}>查看源码</button>}
      <button type="button" className="pm-diagram-expand" aria-label="放大图表"
        onClick={event => {
          event.stopPropagation();
          close.current?.();
          close.current = openDiagramViewer(event.currentTarget, svg, source);
        }}>放大</button>
    </div>
  </div>;
}
