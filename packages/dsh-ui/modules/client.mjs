/** Isolated-client adapter. The caller owns the realm, approved transport and
 * platform seed. Never mount this graph inside Mind's existing React tree. */
export async function startModuleClient({
  target,
  boot,
  staticModules,
  loadBundle,
  resolveAsset,
  Context,
  Loader,
  container,
  configure,
}) {
  if (typeof target?.create !== "function")
    throw new Error("Missing official __ModuleLoader__ bootstrap");
  const modules = target.create({
    boot,
    staticModules,
    loadBundle,
    resolveAsset,
  });
  const ctx = new Context();
  let unmount;
  try {
    await Promise.all(
      modules.manifest.plugins
        .filter((row) => row.immediately)
        .map((row) => modules.prefetch(row.id)),
    );
    await Promise.all(
      modules.manifest.plugins
        .filter((row) => !row.immediately)
        .map((row) => modules.prefetch(row.id)),
    );
    await ctx.plugin(Loader);
    const loader = ctx.get("loader");
    loader.internal = modules;
    await configure?.(ctx);
    await modules.entries.start(loader, modules.manifest);
    const audit = () => {
      const failures = modules.entries.state.getSnapshot().failures;
      if (failures.length) throw new Error(JSON.stringify(failures));
      for (const entry of loader.entries()) {
        if (entry.fiber?.state !== 2)
          throw new Error(
            `Client entry ${entry.options.name} did not activate (state ${entry.fiber?.state})`,
          );
      }
    };
    audit();
    if (container) unmount = ctx.get("uiRenderer").mount(container);
    return {
      ctx,
      modules,
      sync: async (graph) => {
        await modules.entries.sync(graph);
        audit();
      },
      async dispose() {
        unmount?.();
        await ctx.fiber.dispose();
        await modules.dispose();
      },
    };
  } catch (error) {
    unmount?.();
    await ctx.fiber.dispose();
    await modules.dispose();
    throw error;
  }
}
