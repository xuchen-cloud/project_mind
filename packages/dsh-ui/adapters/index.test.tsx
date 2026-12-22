import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('./client.jsx', () => ({ createDshClient: fixture.create }));
vi.mock('./session-model.mjs', () => ({ observeSessionModel: () => () => {} }));
vi.mock('./scroll-edges.mjs', () => ({ installScrollEdges: () => () => {} }));
import { DshConversationHost, DshSettingsHost, disposeDshClients } from './index.jsx';

afterEach(async () => { await disposeDshClients(); vi.clearAllMocks(); });

it('retains separate null and Project clients across UI closure, publishes null events and disposes both on Workspace teardown', async () => {
  const listeners = new Map<number | null, Set<(type: string, data: unknown) => void>>();
  const dispose = vi.fn();
  fixture.create.mockImplementation(async (projectId: number | null) => ({
    ctx: { slots: { renderSlot: () => <div data-testid={projectId === null ? 'workspace-chat' : 'project-chat'} /> } },
    subscribe(listener: (type: string, data: unknown) => void) {
      let group = listeners.get(projectId);
      if (!group) { group = new Set(); listeners.set(projectId, group); }
      group.add(listener);
      return () => { group.delete(listener); };
    },
    select: async (sessionId: string) => ({ sessionId, release: vi.fn() }),
    dispose,
  }));
  const busy = vi.fn(); const runs = vi.fn();
  window.addEventListener('mind:dsh-project-busy', busy);
  window.addEventListener('mind:dsh-session-runs', runs);
  const view = render(<DshConversationHost projectId={null} sessionId="same-id" />);
  await screen.findByTestId('workspace-chat');
  view.rerender(<DshConversationHost projectId={7} sessionId="same-id" />);
  await screen.findByTestId('project-chat');
  view.rerender(<DshConversationHost projectId={null} sessionId="same-id" />);
  await screen.findByTestId('workspace-chat');
  expect(fixture.create.mock.calls).toEqual([[null], [7]]);
  expect(dispose).not.toHaveBeenCalled();
  // Each scope's retained subscription survives its last UI seat.
  act(() => {
    for (const listener of listeners.get(null)!) {
      listener('busy', true);
      listener('sessionRuns', { 'same-id': true });
    }
  });
  expect(busy.mock.calls.at(-1)?.[0].detail).toEqual({ projectId: null, busy: true });
  expect(runs.mock.calls.at(-1)?.[0].detail).toEqual({ projectId: null, runningBySession: { 'same-id': true } });
  view.unmount();
  expect(dispose).not.toHaveBeenCalled();
  await disposeDshClients();
  expect(dispose).toHaveBeenCalledTimes(2);
  expect(runs.mock.calls.map(([event]) => event.detail)).toContainEqual({ projectId: null, runningBySession: {} });
  window.removeEventListener('mind:dsh-project-busy', busy);
  window.removeEventListener('mind:dsh-session-runs', runs);
});

it('mounts Workspace settings with explicit null ownership', async () => {
  fixture.create.mockResolvedValue({
    ctx: { slots: { renderSlot: () => <div>Workspace settings</div> } },
    subscribe: () => () => {}, dispose: vi.fn(),
  });
  render(<DshSettingsHost projectId={null} mode="settings" />);
  await waitFor(() => expect(screen.getByText('Workspace settings')).toBeVisible());
  expect(fixture.create).toHaveBeenCalledWith(null);
});

it('bridges catalog invalidation with scope only across UI closure and rejects stale client generations', async () => {
  const generations: { projectId: number | null; listeners: Set<(type: string, data?: unknown) => void> }[] = [];
  fixture.create.mockImplementation(async (projectId: number | null) => {
    const generation = { projectId, listeners: new Set<(type: string, data?: unknown) => void>() };
    generations.push(generation);
    return {
      ctx: { slots: { renderSlot: () => <div>Catalog scope {String(projectId)}</div> } },
      subscribe(listener: (type: string, data?: unknown) => void) {
        generation.listeners.add(listener);
        return () => generation.listeners.delete(listener);
      },
      dispose: vi.fn(),
    };
  });
  const changed = vi.fn();
  window.addEventListener('mind:dsh-sessions-changed', changed);
  const emit = (generation: typeof generations[number]) => {
    for (const listener of generation.listeners) listener('sessionsChanged', { sessions: ['must-not-leak'] });
  };
  try {
    const view = render(<>
      <DshSettingsHost projectId={null} mode="settings" />
      <DshSettingsHost projectId={7} mode="settings" />
      <DshSettingsHost projectId={8} mode="settings" />
    </>);
    await screen.findByText('Catalog scope 8');
    expect(changed).not.toHaveBeenCalled();
    view.unmount();
    for (const generation of generations) emit(generation);
    expect(changed.mock.calls.map(([event]) => event.detail)).toEqual([
      { projectId: null }, { projectId: 7 }, { projectId: 8 },
    ]);
    const stale = generations[1];
    await disposeDshClients();
    changed.mockClear();
    emit(stale);
    expect(changed).not.toHaveBeenCalled();
    const reopened = render(<DshSettingsHost projectId={7} mode="settings" />);
    await screen.findByText('Catalog scope 7');
    emit(stale);
    expect(changed).not.toHaveBeenCalled();
    emit(generations[3]);
    expect(changed).toHaveBeenCalledOnce();
    expect(changed.mock.calls[0][0].detail).toEqual({ projectId: 7 });
    reopened.unmount();
  } finally { window.removeEventListener('mind:dsh-sessions-changed', changed); }
});

it('evicts the least recently used idle clients beyond three and reconnects them on re-entry', async () => {
  const disposed: number[] = [];
  fixture.create.mockImplementation(async (projectId: number) => ({
    ctx: { slots: { renderSlot: () => <div>Scope {projectId}</div> } },
    subscribe: () => () => {}, isIdle: () => true,
    dispose: async () => { disposed.push(projectId); },
  }));
  const visit = async (projectId: number) => {
    const view = render(<DshSettingsHost projectId={projectId} mode="settings" />);
    await screen.findByText(`Scope ${projectId}`);
    view.unmount();
  };
  for (let id = 1; id <= 6; id++) await visit(id);
  await waitFor(() => expect(disposed).toEqual([1, 2, 3]));
  await visit(4); // touching a cached client makes it most recent
  await visit(7);
  await waitFor(() => expect(disposed).toEqual([1, 2, 3, 5]));
  await visit(1);
  expect(fixture.create.mock.calls.filter(([id]) => id === 1)).toHaveLength(2);
});

it('keeps busy and mounted clients while trimming idle clients, then expires safe clients after five minutes', async () => {
  const disposed: number[] = [];
  const listeners = new Map<number, Set<(type: string) => void>>();
  const busy = new Set([1]);
  fixture.create.mockImplementation(async (projectId: number) => ({
    ctx: { slots: { renderSlot: () => <div>Protected scope {projectId}</div> } },
    subscribe(listener: (type: string) => void) {
      const group = listeners.get(projectId) ?? new Set(); listeners.set(projectId, group);
      group.add(listener); return () => group.delete(listener);
    },
    isIdle: () => !busy.has(projectId),
    dispose: async () => { disposed.push(projectId); },
  }));
  const mounted = render(<DshSettingsHost projectId={10} mode="settings" />);
  await screen.findByText('Protected scope 10');
  for (let id = 1; id <= 5; id++) {
    const view = render(<DshSettingsHost projectId={id} mode="settings" />);
    await screen.findByText(`Protected scope ${id}`);
    view.unmount();
  }
  await waitFor(() => expect(disposed).toEqual([2]));
  expect(disposed).not.toContain(1);
  expect(disposed).not.toContain(10);
  busy.delete(1);
  act(() => listeners.get(1)!.forEach(listener => listener('residency')));
  await waitFor(() => expect(disposed).toEqual([2, 1]));
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 300_001);
  try {
    act(() => listeners.get(3)!.forEach(listener => listener('residency')));
    await waitFor(() => expect(disposed).toEqual([2, 1, 3, 4, 5]));
    expect(disposed).not.toContain(10);
  } finally { clock.mockRestore(); mounted.unmount(); }
});

it('injects separate Chat and Settings FileIcon components through portals without another client', async () => {
  const { useContext } = await import('react');
  const { createPortal } = await import('react-dom');
  const { HostFileIconContext } = await import('./host-file-icon');
  function Contents() {
    const FileIcon = useContext(HostFileIconContext);
    return FileIcon ? <><FileIcon name="inline.unknown" />{createPortal(<FileIcon name="portal.unknown" />, document.body)}</> : <span>Original icons</span>;
  }
  fixture.create.mockResolvedValue({
    ctx: { slots: { renderSlot: () => <Contents /> } },
    select: async (sessionId: string) => ({sessionId,release:vi.fn()}),
    subscribe: () => () => {}, dispose: vi.fn(),
  });
  const ChatIcon=({name}:{name:string})=><span>Chat {name}</span>;
  const SettingsIcon=({name}:{name:string})=><span>Settings {name}</span>;
  const view=render(<><DshConversationHost projectId={9} sessionId="session" FileIcon={ChatIcon}/><DshSettingsHost projectId={9} mode="settings" FileIcon={SettingsIcon}/></>);
  await screen.findByText('Chat inline.unknown');
  await screen.findByText('Settings portal.unknown');
  expect(screen.getByText('Chat portal.unknown')).toBeVisible();
  expect(screen.getByText('Settings inline.unknown')).toBeVisible();
  expect(fixture.create).toHaveBeenCalledExactlyOnceWith(9);
  view.rerender(<DshConversationHost projectId={9} sessionId="session"/>);
  await screen.findByText('Original icons');
  expect(fixture.create).toHaveBeenCalledTimes(1);
});

it('mirrors the shell theme on chat, settings, previews and detached portals without remounting', async () => {
  const { DshFilePreview } = await import('../preview/index.jsx');
  fixture.create.mockResolvedValue({
    ctx: { slots: { renderSlot: () => <span>ready</span> } },
    subscribe: () => () => {},
    select: async (sessionId: string) => ({ sessionId, release() {} }),
    dispose: async () => {},
  });
  const root = document.documentElement;
  const previous = root.dataset.theme;
  root.dataset.theme = 'light';
  const view = render(<>
    <DshConversationHost projectId={7} sessionId="session" />
    <DshSettingsHost projectId={7} mode="settings" />
    <DshFilePreview kind="text" name="theme.txt" text="content" signal={new AbortController().signal} />
  </>);
  try {
    await waitFor(() => expect(screen.getAllByText('ready')).toHaveLength(2));
    const surfaces = [...document.querySelectorAll('.dsh-ui-host')];
    expect(surfaces).toHaveLength(6);
    const check = (dark: boolean) => waitFor(() => {
      for (const surface of surfaces) {
        expect(surface.isConnected).toBe(true);
        expect(surface.hasAttribute('data-ds-dark-theme')).toBe(dark);
      }
    });
    await check(false);
    root.dataset.theme = 'dark';
    await check(true);
    root.dataset.theme = 'light';
    await check(false);
    delete root.dataset.theme;
    document.body.setAttribute('data-ds-dark-theme', '');
    await check(true);
  } finally {
    view.unmount();
    document.body.removeAttribute('data-ds-dark-theme');
    if (previous === undefined) delete root.dataset.theme; else root.dataset.theme = previous;
  }
});
