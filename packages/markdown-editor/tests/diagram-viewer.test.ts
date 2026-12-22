import { fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { openDiagramViewer } from '../src/adapters/diagramViewer';

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

it('opens an isolated image, supports zoom and reset, and restores focus on escape', () => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true, value: function (this: HTMLDialogElement) { this.open = true; },
  });
  const trigger = document.createElement('button');
  document.body.append(trigger);
  trigger.focus();
  const close = openDiagramViewer(trigger, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><path id="same"/></svg>', 'flowchart TD');
  const dialog = screen.getByRole('dialog', { name: '图表查看器' });
  expect(dialog.querySelector('svg')).toBeNull();
  expect(screen.getByRole('img').getAttribute('src')).toContain('data:image/svg+xml');
  fireEvent.click(screen.getByRole('button', { name: '放大' }));
  expect(screen.getByRole('status')).toHaveTextContent('125%');
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  expect(screen.getByRole('status')).toHaveTextContent('100%');
  const copy = screen.getByRole('button', { name: '复制' });
  fireEvent.click(copy);
  expect(screen.getByRole('button', { name: '复制源码' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(copy).toHaveFocus();
  expect(copy).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('group', { name: '选择复制格式' })).toBeNull();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(document.querySelector('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  close();
});
