import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { log } from '../log.js';
import { readJsonFile, writeJsonFile } from '../platform/files.js';
import type { AppPaths } from '../platform/paths.js';
import { VERSION } from '../version.js';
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

/** Run `maybeStartBackgroundUpdate` shortly after the server starts, then every few hours. Returns a stop function. */
export function scheduleBackgroundUpdates(paths: AppPaths, env: NodeJS.ProcessEnv = process.env): () => void {
  const run = (): void => {
    void maybeStartBackgroundUpdate(paths, { env }).catch((error: unknown) => {
      log('warn', 'background_update_failed', { message: error instanceof Error ? error.message : String(error) });
    });
  };
  const delay = Number(env.GARMIN_MCP_AUTO_UPDATE_DELAY_MS);
  const first = setTimeout(run, Number.isFinite(delay) && delay >= 0 ? delay : FIRST_CHECK_DELAY_MS);
  const timer = setInterval(run, CHECK_INTERVAL_MS);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
