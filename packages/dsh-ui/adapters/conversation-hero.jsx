import React, { createContext, useContext } from 'react';
import { InputBar as OriginalInputBar } from '../upstream/client/ui-conversation/src/client/skeleton/InputBar.tsx';
import * as original from '../upstream/client/ui-conversation/src/client/skeleton/EmptyHero.tsx';

export const workspaceLabel = original.workspaceLabel;
export const ConversationWelcomeContext = createContext(undefined);

export function HeroShell(props) {
  const welcome = useContext(ConversationWelcomeContext);
  return welcome ?? <original.HeroShell {...props} />;
}

export function WorkspaceChip(props) {
  // Mind opens the session in a fixed project and has no workspace-picker plugin.
  // Keep the original prompt when the session has no workspace.
  const welcome = useContext(ConversationWelcomeContext);
  return welcome && props.label !== undefined ? null : <original.WorkspaceChip {...props} />;
}

export function InputBar(props) {
  const welcome = useContext(ConversationWelcomeContext);
  const ready = welcome && props.variant === 'hero' && !props.disabled && !props.blocked;
  return <OriginalInputBar {...props} placeholder={ready ? '输入消息，@ 引用，/ 调用指令' : props.placeholder} />;
}
