import { createContext, useContext, type Key, type ReactNode } from 'react';
import { createPortal as portal } from 'react-dom';

const HostPortal = createContext<HTMLElement | null>(null);
export const HostPortalProvider = HostPortal.Provider;

// Read the owner inside a component. Upstream calls createPortal conditionally,
// so using a hook in the factory would change the caller's hook order.
function BodyPortal({ children }: { children: ReactNode }) {
  return portal(children, useContext(HostPortal) ?? document.body);
}

/** Only the embedded primitives' default body destination belongs to the pane. */
export function createPortal(children: ReactNode, target: Element | DocumentFragment, key?: Key | null) {
  return target === document.body
    ? <BodyPortal key={key}>{children}</BodyPortal>
    : portal(children, target, key);
}
