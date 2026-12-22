// The statically compiled inventory page observes no browser module loading.
// Keep its upstream service dependency confined to this plugin's child scope.
const snapshot = Object.freeze({ syncing: false, failures: Object.freeze([]) });
const state = Object.freeze({
  getSnapshot: () => snapshot,
  subscribe: () => () => {},
});
const staticInventoryModules = Object.freeze({
  entries: Object.freeze({ state, retry: () => Promise.resolve() }),
});

export function installPluginInventory(ctx, plugin) {
  if (ctx.get('modules') !== undefined) return ctx.plugin(plugin.default ?? plugin);
  const inventory = ctx.isolate('modules');
  inventory.provide('modules', staticInventoryModules);
  return inventory.plugin(plugin.default ?? plugin);
}
