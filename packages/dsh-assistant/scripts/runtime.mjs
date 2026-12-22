import { installUiModules } from './ui-modules.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { boot, composeEntries, initProfile, loadProfileDirectory, createRuntimeResolution, PluginPackages, readProfilePatches, loadOverlayPatches, loadLayeredEnv, installFailLoud } from '@deepseek-ai/dsh-app-boot';
import { provideCmdline } from '@deepseek-ai/dsh-cmdline';
import { DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment';
import { installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy';
import { installProcessOwnership } from './process-ownership.mjs';
import { installScheduledTasks } from './scheduled-tasks.mjs';
import { assistantEnvironment } from './isolation.mjs';
import { readSharedModel, sharedModelPatches, installSharedCredential, installSharedModelAdmission, assertSharedModelAvailable } from './shared-model.mjs';
import { readContext, bindContext } from './project-workspace.mjs';
import { installContextStreams } from './context-streams.mjs';
import { installStableSessionFork } from './session-fork.mjs';
import { installSessionReferenceScope } from './context-session-reads.mjs';
import { prepareCurrentRuntime } from './current-runtime.mjs';
import { installOfficeService } from './office-service.mjs';
import { installOfficeSelectionService } from './office-selection-service.mjs';
import { createSourceBridge, installSourceService, installSourceTitles } from './source-bridge.mjs';
import { readMindCli, installMindCli } from './mind-cli.mjs';
import { bundledSkillEnvironment, prepareBundledSkills } from './skills.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const embedded = process.argv.includes('--embedded');
const historyOnly = embedded && process.argv.includes('--history-only');
const args = process.argv.slice(2).filter(arg => !['--embedded', '--history-only'].includes(arg));
let input;
let sharedModel;
let context;
let configuration;
let cli;
let sourceBridge;
let parentClosed = false;
if (embedded) {
  input = createInterface({ input: process.stdin });
  input.on('close', () => { parentClosed = true; });
  const frame = await new Promise((resolve, reject) => {
    input.once('line', resolve);
    input.once('close', () => reject(new Error('Main application closed before AI configuration')));
  });
  configuration = JSON.parse(frame);
  if (historyOnly !== (configuration.historyOnly === true)) throw new Error('Invalid history runtime configuration');
  if (!historyOnly) sharedModel = readSharedModel(frame);
  context = await readContext(frame);
  if (!historyOnly) {
    cli = await readMindCli(frame, context);
    sourceBridge = createSourceBridge(input, line => process.stdout.write(line));
  }
}
Object.assign(process.env, assistantEnvironment());
const warnings = [];
let emptySkills;
if (!historyOnly) {
  try {
    await prepareBundledSkills();
    Object.assign(process.env, bundledSkillEnvironment());
  } catch (error) {
    if (!embedded) throw error;
    // Never use a partially prepared directory or re-enable disabled skills.
    emptySkills = await mkdtemp(path.join(tmpdir(), 'mind-empty-skills-'));
    process.env.DSH_BUNDLED_SKILL_DIR = emptySkills;
    warnings.push({ id:'builtin-skills', name:'内置技能包', message:'加载失败，请在设置中打开助手技能包并刷新' });
    process.stderr.write('Bundled skill preparation failed; managed skills unavailable.\n');
  }
}
const home = process.env.DSH_HOME;
if (embedded) await prepareCurrentRuntime({ home, contexts: configuration.contexts ?? [context] });
const cwd = embedded ? home : path.join(home, 'workspace');
await mkdir(cwd, { recursive: true });
process.chdir(cwd);
const environment = loadLayeredEnv('mind-dsh', cwd);
const releaseProxy = historyOnly ? async () => {} : await installProxyFromEnvironment(environment, message => process.stderr.write(`${message}\n`));
const sharedProfile = embedded && process.env.PROJECT_MIND_DSH_PROFILE_DIR;
if (sharedProfile && !path.isAbsolute(sharedProfile)) throw new Error('Main assistant profile directory must be absolute');
const dir = sharedProfile || path.join(home, 'profiles', 'assistant');
initProfile(dir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']);
const installAnchor = path.join(root, 'package.json');
const profile = loadProfileDirectory('mind-dsh', dir, installAnchor);
if (profile.skippedBundles.length) throw new Error(JSON.stringify(profile.skippedBundles));
const resolution = await createRuntimeResolution({ installAnchor, profile });
const overlays = loadOverlayPatches('mind-dsh', path.join(root, 'config', 'desktop.patch.yml'));
const extraPatch = process.env.PROJECT_MIND_DSH_PATCH;
if (extraPatch) overlays.push(...loadOverlayPatches('mind-dsh', path.resolve(extraPatch)));
if (embedded && !historyOnly) overlays.push(...sharedModelPatches(sharedModel));
if (historyOnly) overlays.push(
  { id: 'web-runtime', config: { printUrl: false, openBrowser: false, surfaceContext: true, trustedHosts: [] } },
  ...['llm-deepseek', 'llm-deepseek-account', 'session-title-llm'].map(id => ({ id, disabled: true })),
);
// Cordis replaces config objects as a whole. Preserve official preset rows
// while removing the document tool whose engine is owned by Mind.
const initialContext = { home, patchPath: profile.patchPath, startedBundles: profile.layers.map(layer => layer.packageName), overlayPaths: [], telemetryDisabledEnv: '1' };
for (const row of composeEntries([readProfilePatches('mind-dsh', initialContext, profile)])) {
  if (!['preset-standard', 'preset-ptc'].includes(row.id)) continue;
  overlays.push({ id: row.id, config: { ...row.config, plugins: row.config.plugins.map(plugin => ['tool-document', ...(embedded ? ['tool-schedule'] : [])].includes(plugin.id) ? { ...plugin, disabled: true } : plugin) } });
}
// rc.4 recomposition rereads overlay paths. Keep this process's model routes
// private and preserve Loader __jsExpr objects through JSON serialization.
const overlayDirectory = await mkdtemp(path.join(tmpdir(), 'mind-dsh-overlay-'));
const overlayFile = path.join(overlayDirectory, 'runtime.patch.json');
await writeFile(overlayFile, JSON.stringify(overlays), { mode: 0o600 });
const profileContext = { name: 'assistant', dir, patchPath: profile.patchPath, installAnchor, cwd, home, startedBundles: profile.layers.map(layer => layer.packageName), overlayPaths: [overlayFile], telemetryDisabledEnv: '1' };
const config = path.join(dir, 'cordis.yml');
await writeFile(config, '[]\n');
let ctx;
let mindCli;
let closing;
let stopping = false;
const dispose = () => closing ??= (async () => {
  try { await ctx?.fiber.dispose(); } finally { sourceBridge?.close(); await releaseProxy(); await rm(overlayDirectory, { recursive: true, force: true }); if (emptySkills) await rm(emptySkills, {recursive:true,force:true}); }
})();
const stop = code => {
  if (stopping) return;
  stopping = true;
  const timeout = setTimeout(() => process.exit(code || 1), 5000);
  void dispose().then(() => { clearTimeout(timeout); process.exit(code); }, error => { console.error(error); process.exit(1); });
};
process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));
installFailLoud('mind-dsh', process, dispose);
const readyListeners = [];
try {
  ctx = await boot('mind-dsh', config, readProfilePatches('mind-dsh', profileContext, profile), async host => {
    ctx = host;
    host.provide('profileContext', profileContext);
    host.provide(DSH_LAUNCH_ENVIRONMENT_KEY, environment);
    await installProcessOwnership(host);
    await host.plugin(PluginPackages, { resolution });
    if (embedded && !historyOnly) {
      installSharedCredential(host, sharedModel);
      installSharedModelAdmission(host, sharedModel, warnings);
      host.provide('mindModelAvailability', agent => assertSharedModelAvailable(host, agent, sharedModel));
      mindCli = installMindCli(host, {
        forSession: (...args) => ctx.mindContexts.forSession(...args),
        forAgent: agent => ctx.mindContexts.forAgent(agent),
      }, undefined, sourceBridge);
      installSourceTitles(host);
    }
    provideCmdline(host, { args, exit: stop, ready: { onReady(listener) { readyListeners.push(listener); return () => { const index = readyListeners.indexOf(listener); if (index >= 0) readyListeners.splice(index, 1); }; } } });
  });
  if (embedded && !historyOnly) installUiModules(ctx, dir);
  if (cli) {
    await mindCli;
    if (!ctx.shell || !ctx.sessionController || !ctx.systemPrompt) throw new Error('Native Mind CLI binding requires shell, Session and system prompt services');
  }
  if (embedded) {
    const contexts = await bindContext(ctx, context, { home, cli });
    for (const registered of configuration.contexts ?? []) {
      if (registered.kind !== context.kind || registered.id !== context.id) await contexts.register(registered);
    }
    if (!historyOnly) {
      installStableSessionFork(ctx, contexts);
      installContextStreams(ctx, contexts);
      installSessionReferenceScope(ctx, contexts);
      {
        await installSourceService(ctx, contexts, sourceBridge);
        await installOfficeService(ctx, contexts, sourceBridge);
        await installOfficeSelectionService(ctx, contexts, sourceBridge);
      }
      await installScheduledTasks(ctx, contexts, home);
    }
  }
  for (const listener of readyListeners) listener();
  if (process.send) process.send({ type: 'ready', port: ctx.webServer.port });
  if (embedded) {
    const entries = [];
    ctx.emit('webserver/entry-url', `http://127.0.0.1:${ctx.webServer.port}/`, entries);
    const url = entries.find(entry => entry.open)?.url;
    if (!url) throw new Error('Embedded runtime requires an authenticated browser entry URL');
    process.stdout.write(`MIND_DSH_READY ${JSON.stringify({ url })}\n`);
    input.on('line', line => { if (line === 'shutdown') stop(0); });
    input.once('close', () => stop(0));
    if (parentClosed) stop(0);
  }
} catch (error) {
  console.error(error);
  await dispose();
  process.exitCode = 1;
}
