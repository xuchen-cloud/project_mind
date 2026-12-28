import { afterEach, expect, it } from 'vitest';
import { applyEditorAppearance, readEditorAppearance } from '../../../packages/editor-chrome/appearance';

const root = document.documentElement;
const initialClass = root.className;
const initialStyle = root.getAttribute('style');
const initialTheme = root.getAttribute('data-theme');
afterEach(() => {
  root.className = initialClass;
  if (initialStyle === null) root.removeAttribute('style'); else root.setAttribute('style', initialStyle);
  if (initialTheme === null) root.removeAttribute('data-theme'); else root.setAttribute('data-theme', initialTheme);
});

it('carries resolved product chrome across an isolated frame while preserving its document styles', () => {
  root.classList.add('mind-modern');
  root.dataset.theme = 'dark';
  root.style.setProperty('--color-bg', '#171717');
  root.style.setProperty('--radius-6', '6px');
  root.style.setProperty('--control-sm', '28px');
  root.style.setProperty('--rich-text-body-line-height', '2.25');
  const frameDocument = document.implementation.createHTMLDocument('Workbook');
  frameDocument.body.innerHTML = '<p style="font-size:18px;color:red">User text</p>';
  const before = frameDocument.body.innerHTML;
  const appearance = readEditorAppearance(document.body);
  applyEditorAppearance(frameDocument, appearance);
  expect(frameDocument.documentElement.classList.contains('mind-modern')).toBe(true);
  expect(frameDocument.documentElement.dataset.theme).toBe('dark');
  expect(frameDocument.documentElement.style.getPropertyValue('--color-bg')).toBe('#171717');
  expect(frameDocument.documentElement.style.getPropertyValue('--control-sm')).toBe('28px');
  expect(frameDocument.documentElement.style.getPropertyValue('--rich-text-body-line-height')).toBe('');
  expect(frameDocument.body.innerHTML).toBe(before);
});

it('updates an existing frame from dark product layout to light and back to classic', () => {
  const frameDocument = document.implementation.createHTMLDocument('Word');
  root.classList.add('mind-modern');
  root.dataset.theme = 'dark';
  applyEditorAppearance(frameDocument, readEditorAppearance(document.body));
  root.dataset.theme = 'light';
  root.style.setProperty('--color-bg', '#ffffff');
  applyEditorAppearance(frameDocument, readEditorAppearance(document.body));
  expect(frameDocument.documentElement.dataset.theme).toBe('light');
  expect(frameDocument.documentElement.style.getPropertyValue('--color-bg')).toBe('#ffffff');
  root.classList.remove('mind-modern');
  applyEditorAppearance(frameDocument, readEditorAppearance(document.body));
  expect(frameDocument.documentElement.classList.contains('mind-modern')).toBe(false);
});
