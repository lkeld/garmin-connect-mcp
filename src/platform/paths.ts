import { homedir } from 'node:os';
import { join } from 'node:path';

export type AppPaths = Readonly<{
  /** Root folder for settings, cached profile data, locks and logs. */
  dataDir: string;
  settingsFile: string;
  /** AES-256-GCM encrypted Garmin tokens; the key lives in the OS credential store. */
  accountFile: string;
  profileFile: string;
  authStateFile: string;
  pendingLoginFile: string;
  oauthFile: string;
  accessCodeFile: string;
  locksDir: string;
  logsDir: string;
  backupsDir: string;
  /** Default destination for downloaded activities, workouts, courses and reports. */
  downloadsDir: string;
}>;

export type PathEnvironment = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
};

/**
 * Resolve the per-user data directory using each operating system's convention:
 * - macOS: ~/Library/Application Support/Garmin Connect MCP
 * - Windows: %APPDATA%\Garmin Connect MCP
 * - Linux/BSD: $XDG_CONFIG_HOME/garmin-connect-mcp (default ~/.config/garmin-connect-mcp)
 * `GARMIN_MCP_HOME` overrides all of them (used by Docker and tests).
 */
export function resolveDataDir({ env = process.env, platform = process.platform, home = homedir() }: PathEnvironment = {}): string {
  const override = env.GARMIN_MCP_HOME?.trim();
  if (override) return override;
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Garmin Connect MCP');
  if (platform === 'win32') return join(env.APPDATA?.trim() || join(home, 'AppData', 'Roaming'), 'Garmin Connect MCP');
  return join(env.XDG_CONFIG_HOME?.trim() || join(home, '.config'), 'garmin-connect-mcp');
}

export function resolveDownloadsDir({ env = process.env, platform = process.platform, home = homedir() }: PathEnvironment = {}): string {
  const override = env.GARMIN_MCP_DOWNLOADS?.trim();
  if (override) return override;
  if (env.GARMIN_MCP_HOME?.trim() && platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return join(env.GARMIN_MCP_HOME.trim(), 'downloads');
  }
  const xdg = platform === 'linux' ? env.XDG_DOWNLOAD_DIR?.trim() : undefined;
  return join(xdg || join(home, 'Downloads'), 'Garmin');
}

export function resolvePaths(options: PathEnvironment = {}): AppPaths {
  const dataDir = resolveDataDir(options);
  return Object.freeze({
    dataDir,
    settingsFile: join(dataDir, 'settings.json'),
    accountFile: join(dataDir, 'garmin-account.enc'),
    profileFile: join(dataDir, 'profile.json'),
    authStateFile: join(dataDir, 'auth-state.json'),
    pendingLoginFile: join(dataDir, 'pending-login.json'),
    oauthFile: join(dataDir, 'remote-oauth.json'),
    accessCodeFile: join(dataDir, 'remote-access-code.json'),
    locksDir: join(dataDir, 'locks'),
    logsDir: join(dataDir, 'logs'),
    backupsDir: join(dataDir, 'backups'),
    downloadsDir: resolveDownloadsDir(options),
  });
}
