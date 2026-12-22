import { useLayoutEffect, useState } from 'react';
import { Context } from '@deepseek-ai/cordis';
import { installIconSprite } from '../upstream/client/ui-theme/src/client/icon-sprite.ts';
import { HostPortalProvider } from './host-portal';

// rc.4 icons reference document-wide SVG symbols. Chat and previews share
// one official sprite, without installing the standalone global theme.
let sprite;
let owners = 0;
export function DshSurface({ value, children }) {
  useLayoutEffect(() => {
    if (!sprite) {
      sprite = new Context();
      installIconSprite(sprite);
    }
    owners++;
    return () => {
      if (--owners === 0) {
        void sprite.fiber.dispose();
        sprite = undefined;
      }
    };
  }, []);
  return <HostPortalProvider value={value}>{children}</HostPortalProvider>;
}

// The shell resolves the user's preference (including system mode). Keep the
// legacy body marker for classic windows without changing the document theme.
export function useDshPortal(host, className) {
  const [portal, setPortal] = useState(null);
  useLayoutEffect(() => {
    const node = document.createElement('div');
    node.className = 'dsh-ui-host ' + className;
    document.body.append(node);
    const update = () => {
      const dark = document.documentElement.dataset.theme === 'dark' || document.body.hasAttribute('data-ds-dark-theme');
      node.toggleAttribute('data-ds-dark-theme', dark);
      host.current?.toggleAttribute('data-ds-dark-theme', dark);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
    setPortal(node);
    return () => { observer.disconnect(); node.remove(); };
  }, [host, className]);
  return portal;
}
