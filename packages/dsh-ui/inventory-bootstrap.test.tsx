import { afterEach, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { installPluginInventory } from './adapters/plugin-inventory.mjs';

const contexts: Context[] = [];
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())); });
it('reports missing actual module and authorization services before activating plugin management', () => {
  const ctx = new Context(); contexts.push(ctx);
  const apply = vi.fn();
  expect(() => installPluginInventory(ctx, { inject: ['modules', 'remoteAccess'], apply })).toThrow('modules、remoteAccess');
  expect(ctx.get('modules')).toBeUndefined();
  expect(apply).not.toHaveBeenCalled();
});
it('uses the provided modules and access services without replacing their state', async () => {
  const ctx = new Context(); contexts.push(ctx);
  const snapshot = { syncing: true, failures: [{ id: 'sample', message: 'load failed' }] };
  const modules = { entries: { state: { getSnapshot: () => snapshot }, retry: vi.fn() } };
  const access = { whenAccess: vi.fn() };
  ctx.provide('modules', modules); ctx.provide('remoteAccess', access);
  const apply = vi.fn(function(scope: any) {
    expect(scope.modules).toBe(modules);
    expect(scope.modules.entries.state.getSnapshot()).toBe(snapshot);
    expect(scope.remoteAccess).toBe(access);
  });
  const fiber = installPluginInventory(ctx, { inject: ['modules', 'remoteAccess'], apply });
  await fiber.await();
  expect(apply).toHaveBeenCalledOnce();
});

it('renders actual manager module failures with a working retry', async () => {
  const { render, screen, fireEvent, cleanup } = await import('@testing-library/react');
  const { ClientSyncNotice } = await import('./upstream/client/ui-plugin-manager/src/client/ClientSyncNotice');
  const retry = vi.fn();
  const view = render(<ClientSyncNotice sync={{ syncing: false, failures: [{ id: 'trusted-table', message: 'Module failed' }] }} t={key => key} retry={retry}/>);
  expect(screen.getByText('trusted-table')).toBeInTheDocument();
  expect(screen.getByText('Module failed')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'clientSyncRetry' }));
  expect(retry).toHaveBeenCalledOnce();
  view.unmount(); cleanup();
});
