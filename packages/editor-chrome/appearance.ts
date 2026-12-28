/** Product chrome crosses the iframe boundary explicitly; document styles do not. */
export interface EditorAppearance {
  theme: 'light' | 'dark';
  modern: boolean;
  font: string;
  tokens: Record<string, string>;
}

const chromeTokens = [
  '--font-ui', '--color-bg', '--color-bg-subtle', '--color-bg-muted', '--color-canvas',
  '--color-bg-hover', '--color-bg-active', '--color-border', '--color-border-strong',
  '--color-text-primary', '--color-text-secondary', '--color-text-tertiary', '--color-accent', '--color-danger',
  '--radius-6', '--radius-8', '--space-2', '--space-4', '--space-6', '--space-8', '--space-12',
  '--control-sm', '--control-md', '--type-label-size', '--type-label-line', '--type-caption-size', '--type-caption-line',
  '--weight-medium', '--weight-semibold', '--shadow-md', '--duration-fast', '--duration-standard', '--ease-soft',
] as const;

export function readEditorAppearance(element: HTMLElement): EditorAppearance {
  const document = element.ownerDocument, root = document.documentElement, view = document.defaultView!;
  const css = view.getComputedStyle(root);
  const theme = root.dataset.theme === 'dark' || root.classList.contains('dark') ? 'dark'
    : root.dataset.theme === 'light' ? 'light' : css.colorScheme === 'dark' ? 'dark' : 'light';
  const tokens: Record<string, string> = {};
  for (const name of chromeTokens) {
    const value = css.getPropertyValue(name).trim();
    if (value) tokens[name] = value;
  }
  return { theme, modern: root.classList.contains('mind-modern'), font: view.getComputedStyle(element).fontFamily, tokens };
}

export function applyEditorAppearance(document: Document, appearance: EditorAppearance) {
  const root = document.documentElement;
  root.dataset.theme = appearance.theme;
  root.classList.toggle('mind-modern', appearance.modern);
  for (const [name, value] of Object.entries(appearance.tokens)) root.style.setProperty(name, value);
}
