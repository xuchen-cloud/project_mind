import { createContext, useContext, useLayoutEffect, type Key, type ReactNode } from 'react';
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

/** The embedded client shares Mind's document, but owns only its pane's portal. */
export function HostDocumentPortal({ children, onKeyDown, onKeyDownCapture }:
  import('../upstream/client/ui-renderer/src/client/document-portal').DocumentPortalProps) {
  const target = useContext(HostPortal) ?? document.body;
  useLayoutEffect(() => {
    const page = target.ownerDocument;
    if (onKeyDownCapture) page.addEventListener('keydown', onKeyDownCapture, true);
    if (onKeyDown) page.addEventListener('keydown', onKeyDown);
    return () => {
      if (onKeyDownCapture) page.removeEventListener('keydown', onKeyDownCapture, true);
      if (onKeyDown) page.removeEventListener('keydown', onKeyDown);
    };
  }, [target, onKeyDownCapture, onKeyDown]);
  return portal(<div data-document-portal="" style={{ display: 'contents' }}>{children}</div>, target);
}
