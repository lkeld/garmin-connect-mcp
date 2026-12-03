import { z } from 'zod';
import { ClientManager } from '../clients/manager.js';
import { GarminApiError, GarminNotConnectedError } from '../garmin/client.js';
import { installComposites } from '../garmin/composites.js';
import { browserSignIn, GarminAuthError } from '../garmin/sso.js';
import { regionSchema } from '../garmin/types.js';
import { VaultError } from '../garmin/vault.js';
import { recentLogLines } from '../log.js';
import { summarizeActivity } from '../mcp/tools/activities.js';
import { engineCommand, type Runtime } from '../runtime.js';
import { settingsPatchSchema } from '../settings.js';
import { Updater } from '../update/updater.js';
import { APP_NAME, VERSION } from '../version.js';

/**
 * JSON protocol used by the native desktop apps (SwiftUI, WPF, GTK):
 *   garmin-connect-mcp app <action>   (input: one JSON object on stdin, optional)
 * Output: exactly one JSON line on stdout: {"ok":true,"result":...} or
 * {"ok":false,"error":{"code":"...","message":"..."}}. Exit code is 0 unless the process crashed.
 */
export const APP_ACTIONS = [
  'status', 'sso-config', 'login-ticket', 'login-password', 'login-mfa', 'logout',
  'settings', 'set-settings', 'clients', 'connect-client', 'disconnect-client', 'repair-clients',
  'manual-config', 'test', 'diagnostics', 'complete-onboarding', 'check-update', 'download-update',
] as const;
export type AppAction = (typeof APP_ACTIONS)[number];

const regionInput = z.object({ region: regionSchema.default('global') }).partial();
const ticketInput = z.object({ ticket: z.string().min(4).max(600), region: regionSchema.default('global'), serviceUrl: z.string().url().optional() });
const passwordInput = z.object({ email: z.string().min(3).max(320), password: z.string().min(1).max(4096), region: regionSchema.default('global') });
const mfaInput = z.object({ challenge: z.string().min(10).max(200), code: z.string().min(4).max(32) });
const clientInput = z.object({ id: z.string().min(1).max(60) });

export type AppError = { code: string; message: string };

export function appError(error: unknown): AppError {
  if (error instanceof GarminAuthError) return { code: error.code, message: error.message };
  if (error instanceof GarminNotConnectedError) return { code: 'not_connected', message: error.message };
  if (error instanceof VaultError) return { code: `vault_${error.code}`, message: error.message };
  if (error instanceof GarminApiError) return { code: error.code, message: error.message };
  if (error instanceof z.ZodError) return { code: 'invalid_input', message: error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ') };
  if (error instanceof Error) return { code: 'error', message: error.message };
  return { code: 'error', message: 'Unknown error' };
}

export async function runAppAction(action: string, input: unknown, runtime: Runtime): Promise<unknown> {
  installComposites();
  const manager = () => new ClientManager(runtime.paths, engineCommand());
  switch (action as AppAction) {
    case 'status': {
      const [account, settings] = await Promise.all([runtime.account.status(), runtime.settings.load()]);
      return {
        app: APP_NAME,
        version: VERSION,
        platform: process.platform,
        arch: process.arch,
        dataDir: runtime.paths.dataDir,
        engine: engineCommand(),
        account,
        settings,
        overriddenSettings: runtime.settings.overriddenKeys(),
      };
    }
    case 'sso-config': {
      const { region } = regionInput.parse(input ?? {});
      return browserSignIn(region ?? (await runtime.settings.load()).region);
    }
    case 'login-ticket': {
      const { ticket, region, serviceUrl } = ticketInput.parse(input);
      return { account: await runtime.account.loginWithTicket(ticket, region, serviceUrl) };
    }
    case 'login-password': {
      const { email, password, region } = passwordInput.parse(input);
      return runtime.account.loginWithPassword(email, password, region);
    }
    case 'login-mfa': {
      const { challenge, code } = mfaInput.parse(input);
      return { account: await runtime.account.submitMfa(challenge, code) };
    }
    case 'logout':
      await runtime.account.logout();
      return { signedOut: true };
    case 'settings':
      return runtime.settings.load();
    case 'set-settings':
      return runtime.settings.update(settingsPatchSchema.parse(input ?? {}));
    case 'complete-onboarding':
      return runtime.settings.update({ onboardingCompleted: true });
    case 'clients':
      return { clients: await manager().list(), engine: engineCommand() };
    case 'connect-client':
      return manager().connect(clientInput.parse(input).id);
    case 'disconnect-client':
      return manager().disconnect(clientInput.parse(input).id);
    case 'repair-clients':
      return { repaired: await manager().repair() };
    case 'manual-config':
      return { config: manager().manualConfig(), engine: engineCommand() };
    case 'test': {
      const started = Date.now();
      const profile = await runtime.client.profile(true);
      const latencyMs = Date.now() - started;
      const today = await runtime.client.today();
      const [last, summary] = await Promise.all([
        runtime.runner.run('get_last_activity').then((result) => result.data).catch(() => null),
        runtime.runner.run('get_user_summary', { params: { calendarDate: today } }).then((result) => result.data).catch(() => null),
      ]);
      const day = summary && typeof summary === 'object' ? summary as Record<string, unknown> : {};
      return {
        ok: true,
        latencyMs,
        name: profile.fullName ?? profile.displayName ?? null,
        timeZone: profile.timeZone ?? null,
        today: { date: today, steps: day.totalSteps ?? null, restingHeartRate: day.restingHeartRate ?? null },
        lastActivity: last ? summarizeActivity(last) : null,
      };
    }
    case 'check-update': {
      const { force } = z.object({ force: z.boolean().default(false) }).parse(input ?? {});
      return new Updater(runtime.paths).check(force ? 0 : 6 * 60 * 60_000);
    }
    case 'download-update': {
      const updater = new Updater(runtime.paths);
      return updater.download(await updater.check());
    }
    case 'diagnostics': {
      const [account, settings, clients] = await Promise.all([runtime.account.status(), runtime.settings.load(), manager().list()]);
      return {
        version: VERSION,
        platform: `${process.platform} ${process.arch}`,
        runtime: typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined' ? 'bun' : `node ${process.version}`,
        dataDir: runtime.paths.dataDir,
        downloadsDir: settings.downloadsDir ?? runtime.paths.downloadsDir,
        engine: engineCommand(),
        connected: account.connected,
        needsReauth: account.needsReauth,
        secretStore: account.secretStore,
        permissions: settings.permissions,
        clients: clients.map(({ id, installed, configured, upToDate, error }) => ({ id, installed, configured, upToDate, error })),
        recentLog: await recentLogLines(runtime.paths.logsDir, 60),
      };
    }
    default:
      throw new Error(`Unknown app action "${action}". Known: ${APP_ACTIONS.join(', ')}`);
  }
}
