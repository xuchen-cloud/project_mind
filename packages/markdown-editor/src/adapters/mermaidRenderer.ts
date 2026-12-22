import type { DiagramResult } from '../genoffice/editor/diagrams';
import type { DiagramTheme } from './diagramTheme';

export const MERMAID_LANGUAGE = 'mermaid';
export const MERMAID_TEMPLATE = [
  '```mermaid', 'flowchart LR', '    A[开始] --> B{确认方案}',
  '    B -->|通过| C[完成]', '    B -->|调整| A', '```',
].join('\n');

// Keep the upstream rounded geometry and directional contrast, in graphite.
// Set both Mermaid's theme and the post-processor's flowchart variables.
function graphiteTheme(dark: boolean) {
  const node = dark ? '#303236' : '#f6f8fa';
  const paper = dark ? '#242629' : '#ffffff';
  const text = dark ? '#e7e9eb' : '#1f2328';
  const border = dark ? '#73777e' : '#aeb4bb';
  const line = dark ? '#b0b5bc' : '#646b73';
  const emphasis = dark ? '#d2d6db' : '#505860';
  return {
    background: dark ? '#202124' : '#ffffff',
    primaryColor: node, primaryBorderColor: border, primaryTextColor: text,
    secondaryColor: paper, secondaryBorderColor: line, secondaryTextColor: text,
    tertiaryColor: paper, tertiaryBorderColor: border, tertiaryTextColor: text,
    mainBkg: node, nodeBkg: node, nodeBorder: border, nodeTextColor: text,
    clusterBkg: paper, clusterBorder: border, edgeLabelBackground: paper,
    textColor: text, titleColor: text, lineColor: line, arrowheadColor: line,
    flowchartNodeColor: node, flowchartNodeBorderColor: border, flowchartTextColor: text,
    flowchartDecisionColor: paper, flowchartLineColor: line,
    flowchartEdgeLabelColor: paper, flowchartEdgeLabelBorderColor: border,
    gptMermaidLineRight: emphasis, gptMermaidLineDown: emphasis,
    gptMermaidLineLeft: line, gptMermaidLineUp: line,
    actorBkg: node, actorBorder: border, actorTextColor: text, actorLineColor: line,
    signalColor: line, signalTextColor: text, labelBoxBkgColor: paper,
    labelBoxBorderColor: border, labelTextColor: text, loopTextColor: text,
    sectionBkgColor: paper, sectionBkgColor2: node, taskBkgColor: node,
    taskBorderColor: border, taskTextColor: text, taskTextOutsideColor: text,
    activeTaskBkgColor: node, activeTaskBorderColor: line,
    doneTaskBkgColor: paper, doneTaskBorderColor: border,
    noteBkgColor: node, noteBorderColor: border, noteTextColor: text,
  };
}

// Both modules are local assets. Use only the SVG API; the upstream page
// scanner, global stylesheet and classic-script loader must stay inactive.
export async function loadMermaid() {
  return (await import('../../vendor/gpt-mermaid/gpt-mermaid.runtime.min.mjs')).default;
}

export async function renderMermaid(source: string, theme: DiagramTheme = 'light'): Promise<DiagramResult> {
  try {
    const [runtime, { renderSvg }] = await Promise.all([
      loadMermaid(), import('../../vendor/gpt-mermaid/gpt-mermaid.esm.mjs'),
    ]);
    const dark = theme === 'dark';
    const themeVariables = graphiteTheme(dark);
    // renderSvg serializes initialize + render per runtime. An export can use
    // light ink while an editor requests the dark palette without racing it.
    const { svg, width, height } = await renderSvg(source, {
      runtime, preset: dark ? 'nord' : 'github', autoInjectStyles: false,
      adaptiveLayout: { maxWidth: 640, maxHeight: 900, gap: 44 },
      themeVariables,
    });
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    // This runtime already emits scoped theme CSS. Remove the extra global
    // compatibility sheet before embedding multiple SVGs in an editor.
    root.querySelector('style#mgpt-global-theme')?.remove();
    // Upstream assumes its own scrollable canvas. Let inline previews and
    // printed diagrams shrink to the document column without cropping.
    root.style.removeProperty('max-width');
    // Layout can leave near-zero origins such as 1.45e-11. Document
    // rasterizers read decimal viewBox coordinates, including for DOCX.
    const box = root.getAttribute('viewBox')?.split(/[\s,]+/).map(Number);
    if (box) {
      root.setAttribute('viewBox', box.map(n => Math.abs(n) < 1e-6 ? 0 : n).join(' '));
    }
    root.setAttribute('data-diagram-paper', theme);
    root.style.backgroundColor = themeVariables.background;
    // Match the 12 px table body in both editors. Scale the whole diagram
    // from the preset's 14 px grid so label bounds and ports stay aligned.
    const scale = 12 / 14;
    root.setAttribute('width', String(width * scale));
    root.setAttribute('height', String(height * scale));
    root.style.setProperty('--diagram-width', width * scale + 'px');
    return { ok: true, svg: root.outerHTML };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
