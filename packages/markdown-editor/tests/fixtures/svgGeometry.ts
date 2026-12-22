import { DOMMatrix, DOMPoint } from '@napi-rs/canvas';

// jsdom has no SVG coordinate system or path measurements. Real positions
// and folding are exercised in mermaid-preview.html with a browser.
Object.assign(globalThis, { DOMPoint, SVGGeometryElement: SVGElement });
Object.defineProperties(SVGElement.prototype, {
  getScreenCTM: { configurable: true, value: () => new DOMMatrix() },
  getTotalLength: { configurable: true, value: () => 0 },
  getPointAtLength: { configurable: true, value: () => new DOMPoint(0, 0) },
  getBBox: { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 24 }) },
  getComputedTextLength: { configurable: true, value: () => 80 },
});
