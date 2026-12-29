import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProjectHomeHeader, ProjectHomeRecentList } from './ProjectHomeHeader';
describe('ProjectHomeHeader', () => {
  it('opens project search and keeps quick note collapsed until requested', () => {
    const search = vi.fn(); const toggle = vi.fn();
    render(<ProjectHomeHeader quickNoteId="quick-note-test" onSearch={search} quickNoteOpen={false} onToggleQuickNote={toggle} />);
    fireEvent.click(screen.getByRole('button', { name: /搜索本项目/ }));
    expect(search).toHaveBeenCalledOnce();
    const quick = screen.getByRole('button', { name: '速记' });
    expect(quick.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(quick); expect(toggle).toHaveBeenCalledOnce();
  });
});

it('opens the actual mixed recent content and labels updated fallback honestly', () => {
  const onOpen = vi.fn();
  const item = { kind: 'session' as const, id: 'session-1', title: '真实会话', visitedAt: 1797890000000 };
  render(<ProjectHomeRecentList items={[item]} visited={false} onOpen={onOpen} />);
  expect(screen.getByRole('region', { name: '最近更新' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /真实会话/ }));
  expect(onOpen).toHaveBeenCalledWith(item);
});

it('supplements sparse true visits with distinct updates under their own heading', () => {
  const visited = { kind: 'record' as const, id: 1, title: '已访问', visitedAt: 1797890000000 };
  const updates = [visited, ...Array.from({ length: 15 }, (_, index) => ({ kind: 'file' as const, id: index + 1, title: `更新文件 ${index}`, visitedAt: 1797890000000 }))];
  render(<ProjectHomeRecentList items={[visited]} visited updates={updates} onOpen={vi.fn()} />);
  expect(screen.getByRole('heading', { name: '最近访问' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: '最近更新' })).toBeTruthy();
  expect(screen.getAllByText('已访问')).toHaveLength(1);
  expect(screen.getAllByRole('button')).toHaveLength(12);
});
it('does not add a second updates heading for fallback or a full visit history', () => {
  const items = Array.from({ length: 6 }, (_, id) => ({ kind: 'record' as const, id, title: `记录 ${id}`, visitedAt: 1797890000000 }));
  const view = render(<ProjectHomeRecentList items={items} visited updates={[{ ...items[0], id: 9 }]} onOpen={vi.fn()} />);
  expect(screen.queryByRole('heading', { name: '最近更新' })).toBeNull();
  view.rerender(<ProjectHomeRecentList items={items} visited={false} updates={items} onOpen={vi.fn()} />);
  expect(screen.getAllByRole('heading', { name: '最近更新' })).toHaveLength(1);
});
it('shows the shortcut hint and labels the expanded quick note clearly', () => {
  render(<ProjectHomeHeader quickNoteId="expanded" onSearch={vi.fn()} quickNoteOpen onToggleQuickNote={vi.fn()} />);
  expect(screen.getByRole('button', { name: '收起速记' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('⌘ K')).toBeTruthy();
});

it('renders the optional history action beside the recent heading', () => {
  const open = vi.fn();
  render(<ProjectHomeRecentList items={[]} visited historyAction={<button onClick={open}>查看全部</button>} onOpen={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '查看全部' }));
  expect(open).toHaveBeenCalledOnce();
});

it('keeps recent records and files aligned and exposes the complete truncated name', () => {
  const items = [
    { kind: 'record' as const, id: 1, title: '  ', visitedAt: 1797890000000 },
    { kind: 'file' as const, id: 2, title: '客户需求评审'.repeat(16) + '.docx', visitedAt: 1797890000000 },
  ];
  render(<ProjectHomeRecentList items={items} visited onOpen={vi.fn()} />);
  const rows = screen.getAllByRole('button');
  expect(rows[0]).toHaveAccessibleName(/未命名记录/);
  for (const row of rows) {
    expect(row.querySelector('.project-home-recent__icon')).toHaveAttribute('aria-hidden', 'true');
    expect(row).toHaveAttribute('data-button-variant', 'layout');
  }
  expect(screen.getByTitle(items[1].title)).toHaveTextContent(items[1].title);
});
