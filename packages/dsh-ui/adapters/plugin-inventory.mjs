/** Install the official manager with its actual module and authorization state. */
export function installPluginInventory(ctx, plugin) {
  const contribution = plugin.default ?? plugin;
  const missing = contribution.inject.filter(name => ctx.get(name) === undefined);
  if (missing.length) throw new Error(`插件管理依赖未就绪：${missing.join('、')}`);
  return ctx.plugin(contribution);
}

/** Register the official settings surfaces after the client's real services. */
export async function installSettings(ctx, { general, manager, agent, subagent, shell }) {
  const fibers = [];
  try {
    for (const plugin of [general, manager, agent, subagent, shell]) {
      const fiber = installPluginInventory(ctx, plugin);
      fibers.push(fiber);
      await fiber.await();
    }
    return fibers;
  } catch (error) {
    await Promise.all(fibers.map(fiber => fiber.dispose()));
    throw error;
  }
}
