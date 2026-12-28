import { act, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { mount } from '../../../packages/office-xlsx/frame-browser';
import type { Model } from '../../../packages/office-xlsx/types';

const originalClass = document.documentElement.className;
const originalTheme = document.documentElement.getAttribute('data-theme');
afterEach(() => {
  document.documentElement.className = originalClass;
  if (originalTheme === null) document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', originalTheme);
  vi.unstubAllGlobals();
});

it('updates the mounted workbook chrome on layout and theme changes without recreating its frame', async () => {
  const send = vi.fn();
  vi.stubGlobal('MessageChannel', class {
    port1 = { postMessage: send, start: vi.fn(), close: vi.fn(), onmessage: null };
    port2 = {};
  });
  const container = document.createElement('div');
  document.body.append(container);
  const onChange = vi.fn();
  const editor = mount(container, { model: {} as Model, edits: [], readOnly: false, onChange }, 'about:blank');
  try {
    const frame = container.querySelector('iframe')!;
    const connect = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { officeXlsx: true, type: 'bootstrap' } }));
    expect(connect).toHaveBeenCalledOnce();
    await act(async () => {
      document.documentElement.classList.add('mind-modern');
      document.documentElement.dataset.theme = 'dark';
    });
    await waitFor(() => expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'update', value: expect.objectContaining({ appearance: expect.objectContaining({ modern: true, theme: 'dark' }) }),
    })));
    expect(container.querySelector('iframe')).toBe(frame);
    expect(onChange).not.toHaveBeenCalled();
    editor.dispose();
    send.mockClear();
    await act(async () => { document.documentElement.classList.remove('mind-modern'); });
    expect(send).not.toHaveBeenCalled();
  } finally {
    editor.dispose();
    container.remove();
  }
});
