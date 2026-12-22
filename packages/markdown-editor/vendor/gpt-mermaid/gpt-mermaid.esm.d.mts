import type runtime from './gpt-mermaid.runtime.min.mjs';

export function renderSvg(source: string, options: {
  runtime: typeof runtime;
  preset: 'github' | 'nord';
  autoInjectStyles: false;
  adaptiveLayout: { maxWidth: number; maxHeight: number; gap: number };
  themeVariables: Record<string, string>;
}): Promise<{ svg: string; width: number; height: number }>;
