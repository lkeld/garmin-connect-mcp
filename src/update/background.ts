import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { log } from '../log.js';
import { readJsonFile, writeJsonFile } from '../platform/files.js';
import type { AppPaths } from '../platform/paths.js';
import { VERSION } from '../version.js';
import { isCompiledBinary } from '../runtime.js';
import { compareVersions, detectInstallKind, Updater, type InstallKind } from './updater.js';

/**
 * Silent updates for people who never reopen the desktop app.
 *
 * The engine is what AI apps run every day (`serve`), so it checks for updates every few hours and,
 * when a newer version is out, starts the desktop app invisibly with `--background-update`. The app
 * installs the signed update in place and exits: no window, no prompt. The running engine keeps
 * working; AI apps pick up the new version the next time they start it.
 */

export const CHECK_INTERVAL_MS = 6 * 60 * 60_000;
/** One attempt per version in this window, so a failing install can't relaunch the app over and over. */
export const RETRY_AFTER_MS = 12 * 60 * 60_000;
const FIRST_CHECK_DELAY_MS = 2 * 60_000;

export type Launcher = { command: string; args: string[] };
export type BackgroundUpdateResult =
  | 'disabled' | 'unsupported' | 'up-to-date' | 'check-failed' | 'already-installed' | 'recently-attempted' | 'started';

/** The macOS app bundle that contains this engine (`…/Garmin Connect MCP.app/Contents/MacOS/garmin-connect-mcp`). */
export function macAppBundle(execPath = process.execPath): string | null {
  const bundle = resolve(dirname(execPath), '..', '..');
  return bundle.endsWith('.app') && existsSync(join(bundle, 'Contents', 'Info.plist')) ? bundle : null;
}

/** `CFBundleShortVersionString` of an installed app bundle (it may already be newer than this running engine). */
export function bundleVersion(bundle: string): string | null {
  try {
    const plist = readFileSync(join(bundle, 'Contents', 'Info.plist'), 'utf8');
    return plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

/** How to start the desktop app invisibly to install an update, or null when this install can't update silently. */
export function backgroundUpdateLauncher(kind: InstallKind, execPath = process.execPath, env: NodeJS.ProcessEnv = process.env): Launcher | null {
  if (kind === 'macos-app') {
    const bundle = macAppBundle(execPath);
    if (!bundle) return null;
    // -n: a separate instance (the app exits at once if it's already open, since that copy updates itself);
    // -g -j: never come to the front, launch hidden.
    const testFeed = env.GARMIN_MCP_APPCAST_URL ? ['--env', `GARMIN_MCP_APPCAST_URL=${env.GARMIN_MCP_APPCAST_URL}`] : [];
    return { command: '/usr/bin/open', args: ['-n', '-g', '-j', ...testFeed, '-a', bundle, '--args', '--background-update'] };
  }
  if (kind === 'windows-setup') {
    const app = join(dirname(execPath), 'Garmin Connect MCP.exe');
    return existsSync(app) ? { command: app, args: ['--background-update'] } : null;
  }
  // .deb/.rpm installs need an administrator password, so the Linux app offers a one-click Install Update instead.
  return null;
}

/** launchd label of the macOS keep-alive agent (apps/macos/LaunchAgents), registered by the app with SMAppService. */
export const MAC_AGENT_LABEL = 'io.github.lkeld.GarminConnectMCP.keepalive';

/** Whether the macOS keep-alive agent is loaded in this user's session. */
export function macAgentLoaded(): boolean {
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  return spawnSync('/bin/launchctl', ['print', `gui/${uid}/${MAC_AGENT_LABEL}`], { stdio: 'ignore', timeout: 5_000 }).status === 0;
}

function fileStamp(path: string): string | null {
  try {
    const info = statSync(path);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return null;
  }
}

/** The engine binary as it was when this process started (packages and installers replace it in place). */
const STARTUP_STAMP = isCompiledBinary() ? fileStamp(process.execPath) : null;

/** `--version` of the binary now on disk at `path` (null if it can't be run). */
function diskVersion(path: string): string | null {
  const result = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true, env: { ...process.env, GARMIN_MCP_AUTO_UPDATE: '0' } });
  const version = result.status === 0 ? result.stdout.trim().split(/\s+/).pop() : undefined;
  return version && /^\d+\.\d+\.\d+/.test(version) ? version : null;
}

/**
 * A newer version installed on disk than the one running (the app or package updated while the AI app kept this
 * engine running). The AI app must restart to use it. macOS reads the bundle version; elsewhere, when the binary
 * was replaced since this process started, the new binary is asked for its version.
 */
export function installedNewerVersion(kind: InstallKind = detectInstallKind(), execPath = process.execPath, startupStamp: string | null = STARTUP_STAMP, readVersion: (path: string) => string | null = diskVersion): string | null {
  let installed: string | null = null;
  if (kind === 'macos-app') {
    const bundle = macAppBundle(execPath);
    installed = bundle ? bundleVersion(bundle) : null;
  } else if (['windows-setup', 'deb', 'rpm', 'standalone'].includes(kind) && startupStamp) {
    const now = fileStamp(execPath);
    if (now && now !== startupStamp) installed = readVersion(execPath);
  }
  return installed && compareVersions(installed, VERSION) > 0 ? installed : null;
}

type Options = {
  env?: NodeJS.ProcessEnv;
  installKind?: InstallKind;
  execPath?: string;
  updater?: Updater;
  launch?: (launcher: Launcher) => void;
  now?: () => number;
};

function launchDetached(launcher: Launcher): void {
  const child = spawn(launcher.command, launcher.args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', (error) => log('warn', 'background_update_launch_failed', { message: error.message }));
  child.unref();
}

export async function maybeStartBackgroundUpdate(paths: AppPaths, options: Options = {}): Promise<BackgroundUpdateResult> {
  const env = options.env ?? process.env;
  if (['0', 'false', 'off', 'no'].includes((env.GARMIN_MCP_AUTO_UPDATE ?? '').trim().toLowerCase())) return 'disabled';
  const kind = options.installKind ?? detectInstallKind(env);
  const execPath = options.execPath ?? process.execPath;
  const launcher = backgroundUpdateLauncher(kind, execPath, env);
  if (!launcher) return 'unsupported';

  const check = await (options.updater ?? new Updater(paths, { installKind: kind })).check(CHECK_INTERVAL_MS);
  if (check.error || !check.available || !check.latestVersion) return check.error ? 'check-failed' : 'up-to-date';
  const latest = check.latestVersion;

  // The app on disk may already have been updated while this engine kept running.
  const bundle = kind === 'macos-app' ? macAppBundle(execPath) : null;
  const installed = bundle ? bundleVersion(bundle) : null;
  if (installed && compareVersions(installed, latest) >= 0) return 'already-installed';

  const now = options.now ?? Date.now;
  const stateFile = join(paths.dataDir, 'background-update.json');
  const state = await readJsonFile<{ version?: string; startedAt?: string }>(stateFile);
  if (state?.version === latest && state.startedAt && now() - Date.parse(state.startedAt) < RETRY_AFTER_MS) return 'recently-attempted';
  await writeJsonFile(stateFile, { version: latest, from: VERSION, startedAt: new Date(now()).toISOString() });

  (options.launch ?? launchDetached)(launcher);
  log('info', 'background_update_started', { from: VERSION, to: latest, kind });
  return 'started';
}

type AgentOptions = Pick<Options, 'env' | 'installKind' | 'execPath' | 'launch'> & { agentLoaded?: () => boolean };
export type AgentResult = 'disabled' | 'unsupported' | 'running' | 'already-attempted' | 'started';

/**
 * Make sure the keep-alive agent is registered (it keeps the Garmin sign-in fresh and installs updates even when
 * no AI app is open). Installs that updated in the background never reopened the app, so the engine asks the app
 * to register it invisibly — once per version, so switching it off in System Settings → Login Items sticks.
 */
export async function maybeRegisterBackgroundAgent(paths: AppPaths, options: AgentOptions = {}): Promise<AgentResult> {
  const env = options.env ?? process.env;
  if (['0', 'false', 'off', 'no'].includes((env.GARMIN_MCP_BACKGROUND_AGENT ?? '').trim().toLowerCase())) return 'disabled';
  const kind = options.installKind ?? detectInstallKind(env);
  const bundle = kind === 'macos-app' ? macAppBundle(options.execPath ?? process.execPath) : null;
  if (!bundle) return 'unsupported';
  if ((options.agentLoaded ?? macAgentLoaded)()) return 'running';
  const stateFile = join(paths.dataDir, 'background-agent.json');
  const state = await readJsonFile<{ version?: string }>(stateFile);
  if (state?.version === VERSION) return 'already-attempted';
  await writeJsonFile(stateFile, { version: VERSION, attemptedAt: new Date().toISOString() });
  (options.launch ?? launchDetached)({ command: '/usr/bin/open', args: ['-n', '-g', '-j', '-a', bundle, '--args', '--register-background-agent'] });
  log('info', 'background_agent_registration_started', { version: VERSION });
  return 'started';
}

/**
 * For the stdio server (what AI apps run): shortly after start and then every few hours, make sure the keep-alive
 * agent exists, then check for updates. Returns a stop function.
 */
export function scheduleBackgroundTasks(paths: AppPaths, env: NodeJS.ProcessEnv = process.env): () => void {
  const run = (): void => {
    void (async () => {
      // A newly registered agent runs at once and checks for updates itself.
      if (await maybeRegisterBackgroundAgent(paths, { env }) === 'started') return;
      await maybeStartBackgroundUpdate(paths, { env });
    })().catch((error: unknown) => {
      log('warn', 'background_task_failed', { message: error instanceof Error ? error.message : String(error) });
    });
  };
  const delay = Number(env.GARMIN_MCP_AUTO_UPDATE_DELAY_MS);
  const first = setTimeout(run, Number.isFinite(delay) && delay >= 0 ? delay : FIRST_CHECK_DELAY_MS);
  const timer = setInterval(run, CHECK_INTERVAL_MS);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
