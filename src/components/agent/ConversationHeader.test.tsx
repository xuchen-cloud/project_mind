import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ConversationHeader } from './ConversationHeader';
import { useUiStore } from '../../state/ui-store';


const props = {
  workspaceRoot: '/workspace', projectId: 1, session: null,
  newDisabled: false, switching: false,
  onNew: vi.fn(), onExpand: vi.fn(), onHistory: vi.fn(),
  onClose: vi.fn(),
};
beforeEach(() => useUiStore.setState({ todoRailMode: 'pinned' }));
it('toggles the shared sidebar mode from the compact header', () => {
  render(<ConversationHeader {...props} />);
  const unpin = screen.getByRole('button', { name: '取消固定右侧栏' });
  expect(unpin).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(unpin);
  expect(useUiStore.getState().todoRailMode).toBe('floating');
  const pin = screen.getByRole('button', { name: '固定右侧栏' });
  expect(pin).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(pin);
  expect(useUiStore.getState().todoRailMode).toBe('pinned');
});
it('keeps history available while waiting for a real session to expand', () => {
  render(<ConversationHeader {...props} />);
  expect(screen.getByRole('button', { name: '展开会话' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '历史会话' }));
  expect(props.onHistory).toHaveBeenCalledOnce();
});
