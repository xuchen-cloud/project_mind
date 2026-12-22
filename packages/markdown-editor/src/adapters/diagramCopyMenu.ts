import { copyDiagram, supportsSvgClipboard } from './diagramClipboard';

// Both Tiptap node views and the modal use this same disclosure. Attach
// document listeners only while it is open, including during keyboard use.
export function bindDiagramCopy(button: HTMLButtonElement, source: string, svg: string) {
  let menu: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  button.classList.add('pm-diagram-copy');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-live', 'polite');
  const reset = () => {
    clearTimeout(timer);
    button.textContent = '复制';
    button.removeAttribute('title');
    delete button.dataset.feedback;
  };
  const dismiss = () => {
    menu?.remove();
    menu = undefined;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('focusin', outside, true);
    document.removeEventListener('keydown', escape, true);
  };
  const outside = (event: Event) => {
    if (event.target instanceof Node && !button.contains(event.target) && !menu?.contains(event.target)) dismiss();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
    button.focus({ preventScroll: true });
  };
  const toggle = () => {
    if (button.hasAttribute('aria-busy')) return;
    if (menu) return dismiss();
    reset();
    menu = document.createElement('span');
    menu.className = 'pm-diagram-copy-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', '选择复制格式');
    const formats = [
      ['source', '复制源码'],
      ['svg', supportsSvgClipboard() ? '复制 SVG' : '复制 SVG 源码'],
      ['png', '复制 PNG（高清）'],
    ] as const;
    for (const [format, label] of formats) {
      const item = document.createElement('button');
      item.type = 'button';
      item.textContent = label;
      item.addEventListener('click', async () => {
        dismiss();
        button.focus({ preventScroll: true });
        button.setAttribute('aria-busy', 'true');
        try {
          await copyDiagram(format, source, svg);
          if (!disposed) button.textContent = '已复制';
        } catch (error) {
          if (!disposed) {
            button.textContent = '复制失败';
            button.title = String(error);
          }
        } finally {
          if (!disposed) {
            button.removeAttribute('aria-busy');
            button.dataset.feedback = 'true';
            timer = setTimeout(reset, 1800);
          }
        }
      });
      menu.append(item);
    }
    button.after(menu);
    const header = button.closest('.pm-diagram-viewer header');
    if (header) {
      const edge = menu.offsetWidth / 2 + 4;
      const center = button.offsetLeft + button.offsetWidth / 2;
      menu.style.left = Math.max(edge, Math.min(center, header.clientWidth - edge)) + 'px';
      menu.style.top = (button.offsetTop + button.offsetHeight + 4) + 'px';
    }
    button.setAttribute('aria-expanded', 'true');
    if (menu.getBoundingClientRect().bottom > window.innerHeight) menu.classList.add('pm-diagram-copy-above');
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', escape, true);
    menu.querySelector('button')?.focus({ preventScroll: true });
  };
  reset();
  button.addEventListener('click', toggle);
  return () => {
    disposed = true;
    dismiss();
    reset();
    button.removeAttribute('aria-busy');
    button.removeEventListener('click', toggle);
  };
}
