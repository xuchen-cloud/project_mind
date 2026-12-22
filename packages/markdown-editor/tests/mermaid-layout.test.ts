import './fixtures/svgGeometry';
import { expect, it } from 'vitest';
import { renderSafeDiagram } from '../src/adapters/diagramPreviewSafety';
import { parseSvgViewBox } from '../src/genoffice/editor/diagrams';
import { flowchart, longFlow } from './fixtures/mermaid';

it('renders the compact graphite GPT style and keeps all labels of a long chain', async () => {
  const result = await renderSafeDiagram('mermaid', longFlow);
  if (!result.ok) throw Error(result.error);
  const svg = new DOMParser().parseFromString(result.svg, 'image/svg+xml').documentElement;
  expect(result.svg).toContain('#f6f8fa');
  expect(result.svg).toContain('#646b73');
  expect(result.svg).not.toContain('#2563eb');
  const naturalWidth = Number(svg.getAttribute('viewBox')!.split(/\s+/)[2]);
  expect(Number(svg.getAttribute('width')) / naturalWidth * 14).toBeCloseTo(12);
  expect(svg.style.maxWidth).not.toBe('none');
  expect(svg.querySelectorAll('g.node')).toHaveLength(12);
  expect(svg.querySelectorAll('path[data-edge="true"]')).toHaveLength(11);
  expect(svg.textContent).toContain('项目步骤12');
  expect(svg.getAttribute('data-gptm-adaptive')).toBeTruthy();
});

it('retains decimal viewBox geometry for document export of a flowchart with a return edge', async () => {
  const result = await renderSafeDiagram('mermaid', flowchart);
  if (!result.ok) throw Error(result.error);
  expect(parseSvgViewBox(result.svg)).not.toBeNull();
});
