import { DshSurface } from './adapters/surface.jsx';
import { cleanup, render, waitFor } from '@testing-library/react';
import { createPortal as createApplicationPortal } from 'react-dom';
import { afterEach, expect, it } from 'vitest';
import { HostPortalProvider, HostDocumentPortal, createPortal } from './adapters/host-portal';
import { Modal } from './upstream/client/ui-primitives/src/client/Modal';
import { MenuSurface } from './upstream/client/ui-primitives/src/client/MenuSurface';

const containers: HTMLElement[] = [];
afterEach(() => {
  cleanup();
  for (const container of containers.splice(0)) container.remove();
});
function container() {
  const element = document.createElement('div');
  document.body.append(element);
  containers.push(element);
  return element;
}
function Floating({ name }: {name: string}) {
  return <>
    <Modal open title={name} closeLabel="Close" onClose={() => {}}>{name} dialog</Modal>
    {createPortal(<MenuSurface data-testid={`${name}-menu`}>{name} menu</MenuSurface>, document.body)}
  </>;
}
function expectScopedContent(target: HTMLElement, name: string) {
  expect(target.querySelector(`[role="dialog"][aria-label="${name}"]`)).toHaveTextContent(`${name} dialog`);
  const menu = target.querySelector(`[data-testid="${name}-menu"]`);
  const backing = target.querySelector('[data-menu-backing]');
  expect(menu).not.toBeNull();
  expect(backing).not.toBeNull();
  // CSS anchor positioning requires each backing to follow its menu anchor.
  expect(menu!.compareDocumentPosition(backing!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(target.lastElementChild).toBe(backing);
}

it('uses the nearest nested provider and leaves application portals and explicit DSH containers unchanged', () => {
  const outer=container(), inner=container(), explicit=container();
  const view=render(<HostPortalProvider value={outer}>
    <Floating name="Outer"/>
    <HostPortalProvider value={inner}>
      <Floating name="Inner"/>
      {createPortal(<span data-testid="explicit-dsh">Explicit DSH</span>, explicit)}
      {createApplicationPortal(<span data-testid="application">Application</span>, document.body)}
    </HostPortalProvider>
  </HostPortalProvider>);
  expectScopedContent(outer,'Outer');
  expectScopedContent(inner,'Inner');
  expect(outer).not.toHaveTextContent('Inner');
  expect(inner).not.toHaveTextContent('Outer');
  expect(explicit.querySelector('[data-testid="explicit-dsh"]')?.parentElement).toBe(explicit);
  expect(document.querySelector('[data-testid="application"]')?.parentElement).toBe(document.body);
  view.unmount();
  expect(outer).toBeEmptyDOMElement();
  expect(inner).toBeEmptyDOMElement();
  expect(explicit).toBeEmptyDOMElement();
  expect(document.querySelector('[data-testid="application"]')).toBeNull();
});

it('moves mounted modal, menu and backing completely when provider changes and cleans the new container', () => {
  const first=container(), second=container();
  const view=render(<HostPortalProvider value={first}><Floating name="Moving"/></HostPortalProvider>);
  expectScopedContent(first,'Moving');
  expect(second).toBeEmptyDOMElement();
  view.rerender(<HostPortalProvider value={second}><Floating name="Moving"/></HostPortalProvider>);
  expect(first).toBeEmptyDOMElement();
  expectScopedContent(second,'Moving');
  expect(document.querySelectorAll('[data-testid="Moving-menu"]')).toHaveLength(1);
  expect(document.querySelectorAll('[data-menu-backing]')).toHaveLength(1);
  view.unmount();
  expect(first).toBeEmptyDOMElement();
  expect(second).toBeEmptyDOMElement();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('[data-menu-backing]')).toBeNull();
});

it('shares the official sprite until the last pane closes and scopes rc.4 document portals', async () => {
  const left = container(), right = container();
  const pane = (target: HTMLElement) => <DshSurface value={target}>
    <HostDocumentPortal><Floating name={target === left ? 'Left' : 'Right'}/></HostDocumentPortal>
  </DshSurface>;
  const one = render(pane(left)), two = render(pane(right));
  expect(document.querySelectorAll('[data-dsh-icon-sprite]')).toHaveLength(1);
  expect(left.querySelector('[data-document-portal]')).toBeInTheDocument();
  const symbol = right.querySelector('use')!.getAttribute('href')!;
  expect(document.querySelector(symbol)?.tagName).toBe('symbol');
  one.unmount();
  expect(left.querySelector('[data-document-portal]')).toBeNull();
  expect(document.querySelector(symbol)).toBeInTheDocument();
  two.unmount();
  await waitFor(() => expect(document.querySelector('[data-dsh-icon-sprite]')).toBeNull());
});
