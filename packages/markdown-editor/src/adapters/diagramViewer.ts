import { bindDiagramCopy } from './diagramCopyMenu';
import { getDiagramTheme } from './diagramTheme';
import './diagramViewer.css';

interface Point { x: number; y: number }

// The image keeps SVG IDs and styles out of the editor document. The owning
// node view calls the returned disposer when its diagram is replaced.
export function openDiagramViewer(trigger: HTMLElement, svg: string, source: string): () => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'pm-diagram-viewer';
  dialog.dataset.theme = getDiagramTheme();
  dialog.setAttribute('aria-label', '图表查看器');
  const bar = document.createElement('header');
  const stage = document.createElement('div');
  stage.className = 'pm-diagram-viewer-stage';
  stage.tabIndex = 0;
  stage.setAttribute('aria-label', '图表，可拖动平移、滚轮缩放');
  const img = document.createElement('img');
  img.alt = '放大的图表';
  img.draggable = false;
  const output = document.createElement('output');
  output.setAttribute('aria-live', 'polite');

  let scale = 1, x = 0, y = 0;
  let fitting = true;
  const render = () => {
    img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    output.textContent = `${Math.round(scale * 100)}%`;
  };
  const reset = (fit: boolean) => {
    fitting = fit;
    x = y = 0;
    scale = fit && img.naturalWidth && img.naturalHeight && stage.clientWidth > 40 && stage.clientHeight > 40
      ? Math.min(4, (stage.clientWidth - 40) / img.naturalWidth, (stage.clientHeight - 40) / img.naturalHeight)
      : 1;
    render();
  };
  const zoom = (factor: number, anchor?: Point) => {
    fitting = false;
    const bounds = stage.getBoundingClientRect();
    const dx = anchor ? anchor.x - bounds.left - bounds.width / 2 : 0;
    const dy = anchor ? anchor.y - bounds.top - bounds.height / 2 : 0;
    const next = Math.min(8, Math.max(Math.min(scale, 0.05), scale * factor));
    x = dx + (x - dx) * next / scale;
    y = dy + (y - dy) * next / scale;
    scale = next;
    render();
  };
  const observer = new ResizeObserver(() => { if (fitting) reset(true); });
  const close = () => {
    if (!dialog.isConnected) return;
    observer.disconnect();
    disposeCopy();
    dialog.remove();
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  };
  const button = (label: string, action: () => void) => {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = label;
    control.onclick = action;
    bar.append(control);
    return control;
  };
  button('适应窗口', () => reset(true));
  button('缩小', () => zoom(0.8));
  bar.append(output);
  button('放大', () => zoom(1.25));
  button('100%', () => reset(false));
  const copy = document.createElement('button');
  copy.type = 'button';
  bar.append(copy);
  const disposeCopy = bindDiagramCopy(copy, source, svg);
  const dismiss = button('关闭', close);
  stage.append(img);
  dialog.append(bar, stage);
  document.body.append(dialog);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('close', close);
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (['+', '=', '-', '0'].includes(event.key)) event.preventDefault();
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === '+' || event.key === '=') zoom(1.25);
    if (event.key === '-') zoom(0.8);
    if (event.key === '0') reset(true);
  });
  stage.addEventListener('wheel', event => {
    event.preventDefault();
    zoom(Math.exp(-event.deltaY * 0.002), { x: event.clientX, y: event.clientY });
  }, { passive: false });

  const points = new Map<number, Point>();
  stage.onpointerdown = event => {
    if (event.button !== 0 || points.size >= 2) return;
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    stage.setPointerCapture(event.pointerId);
  };
  stage.onpointermove = event => {
    const old = points.get(event.pointerId);
    if (!old) return;
    const other = [...points.values()].find(point => point !== old);
    const next = { x: event.clientX, y: event.clientY };
    if (other) {
      const distance = Math.hypot(old.x - other.x, old.y - other.y);
      if (distance) zoom(Math.hypot(next.x - other.x, next.y - other.y) / distance, other);
    } else {
      fitting = false;
      x += next.x - old.x;
      y += next.y - old.y;
      render();
    }
    points.set(event.pointerId, next);
  };
  stage.onlostpointercapture = event => { points.delete(event.pointerId); };
  img.onload = () => { if (dialog.isConnected && fitting) reset(true); };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  dialog.showModal();
  observer.observe(stage);
  reset(true);
  dismiss.focus();
  return close;
}
