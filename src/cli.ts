import { createInterface } from 'node:readline/promises';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { appError, runAppAction } from './app/protocol.js';
import { ClientManager } from './clients/manager.js';
import { installComposites } from './garmin/composites.js';
import { browserSignIn, GarminAuthError } from './garmin/sso.js';
import { regionSchema, type Region } from './garmin/types.js';
import { configureLogging, log } from './log.js';
import { createGarminMcpServer } from './mcp/server.js';
import { keyStoreFor } from './platform/secrets.js';
import { createRuntime, engineCommand, type Runtime } from './runtime.js';
import { PERMISSION_LEVELS, type PermissionLevel, type SettingsPatch } from './settings.js';
import { APP_NAME, VERSION } from './version.js';

type Args = { positional: string[]; flags: Record<string, string | boolean> };

export function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index] as string;
    if (value === '--') { positional.push(...argv.slice(index + 1)); break; }
    if (value.startsWith('--')) {
      const [name, inline] = value.slice(2).split('=', 2) as [string, string | undefined];
      if (inline !== undefined) flags[name] = inline;
      else if (argv[index + 1] !== undefined && !(argv[index + 1] as string).startsWith('-') && !BOOLEAN_FLAGS.has(name)) flags[name] = argv[++index] as string;
      else flags[name] = true;
    } else if (value.startsWith('-') && value.length === 2) {
      flags[{ h: 'help', v: 'version', j: 'json' }[value[1] as string] ?? value[1] as string] = true;
    } else {
      positional.push(value);
    }
  }
  return { positional, flags };
}

const BOOLEAN_FLAGS = new Set(['json', 'help', 'version', 'http', 'password-stdin', 'reset', 'all', 'yes']);

const HELP = `${APP_NAME} ${VERSION}
Use your Garmin Connect data in Claude, ChatGPT-style assistants, Cursor and other AI apps.

Usage: garmin-connect-mcp <command> [options]

Getting started
  login                      Sign in to Garmin (email, password, verification code)
  connect [app|all]          Add Garmin to an AI app (no argument lists the apps)
  status                     Show what is connected and allowed

Everyday
  disconnect <app|all>       Remove Garmin from an AI app (or all of them)
  apps                       List supported AI apps on this computer
  config get                 Show settings
  config set <key> <value>   permissions read|write|full · region global|china · downloadsDir <path>
                             maxResponseChars <n> · rawApi true|false
  logout                     Sign out and delete the saved Garmin sign-in
  doctor                     Check for common problems
  update [--check]           Update this copy (standalone installs) or show how to update

Server
  serve                      Run the MCP server over stdio (AI apps launch this)
  serve --http               Run a remote MCP server for other devices (see docs/SELF_HOSTING.md)
       [--port 8765] [--host 127.0.0.1] [--public-url https://garmin.example.com]
  access-code [--reset]      Show or reset the remote access code (serve --http)
  keepalive                  Refresh the Garmin sign-in and install updates (the background agent runs this)

Options
  --json                     Machine-readable output for status/apps/config
  --version, --help

Login options (for scripts and servers)
  --email <address> --password-stdin [--region china]
  --challenge <token> --code <123456>   Finish a pending two-step verification

Desktop apps: garmin-connect-mcp app <action> (JSON protocol, see docs/ARCHITECTURE.md)`;

function out(text = ''): void {
  process.stdout.write(`${text}\n`);
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString('utf8');
}

async function prompt(question: string): Promise<string> {
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await reader.question(question)).trim();
  } finally {
    reader.close();
  }
}

async function promptHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) return prompt(question);
  process.stdout.write(question);
  return new Promise((resolve) => {
    let value = '';
    const stdin = process.stdin;
    const finish = (): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      process.stdout.write('\n');
    };
    const onData = (chunk: Buffer | string): void => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\r' || character === '\n' || character === '\u0004') { finish(); resolve(value); return; }
        if (character === '\u0003') { finish(); process.exit(130); }
        if (character === '\u007f' || character === '\b') { value = value.slice(0, -1); continue; }
        value += character;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

const PERMISSION_LABELS: Record<PermissionLevel, string> = {
  read: 'Read only',
  write: 'Read & write (deleting is off)',
  full: 'Full access (including deletes)',
};

async function commandLogin(runtime: Runtime, args: Args): Promise<number> {
  const region = regionSchema.parse(typeof args.flags.region === 'string' ? args.flags.region : (await runtime.settings.load()).region) as Region;
  if (typeof args.flags.challenge === 'string' && typeof args.flags.code === 'string') {
    const account = await runtime.account.submitMfa(args.flags.challenge, args.flags.code);
    out(`Signed in to Garmin as ${account.fullName ?? account.displayName ?? 'your account'}.`);
    return 0;
  }
  const interactive = Boolean(process.stdin.isTTY);
  if (interactive) {
    out(`${APP_NAME} — sign in to Garmin Connect`);
    out('Your password is sent only to Garmin and is never saved. The desktop app can also sign in with Garmin\'s own page.\n');
  }
  const email = typeof args.flags.email === 'string' ? args.flags.email : await prompt('Garmin email: ');
  const password = args.flags['password-stdin'] ? (await readStdin()).replace(/\r?\n$/, '') : await promptHidden('Password: ');
  if (!email || !password) throw new Error('Email and password are required');
  if (interactive) out('Signing in…');
  const result = await runtime.account.loginWithPassword(email, password, region);
  if (result.status === 'success') {
    out(`Signed in as ${result.account.fullName ?? result.account.displayName ?? email}.`);
    out('Next: run `garmin-connect-mcp connect` to add Garmin to your AI app.');
    return 0;
  }
  if (!interactive) {
    out(JSON.stringify({ status: 'mfa', method: result.method, challenge: result.challenge, next: 'garmin-connect-mcp login --challenge <challenge> --code <code>' }));
    return 2;
  }
  out(`Garmin sent a verification code (${result.method}).`);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const code = await prompt('Verification code: ');
    try {
      const account = await runtime.account.submitMfa(result.challenge, code);
      out(`Signed in as ${account.fullName ?? account.displayName ?? email}.`);
      out('Next: run `garmin-connect-mcp connect` to add Garmin to your AI app.');
      return 0;
    } catch (error) {
      if (!(error instanceof GarminAuthError) || error.code !== 'invalid_mfa' || attempt === 2) throw error;
      out(error.message);
    }
  }
  return 1;
}

async function commandStatus(runtime: Runtime, args: Args): Promise<number> {
  const result = await runAppAction('status', {}, runtime) as Record<string, unknown>;
  const clients = await new ClientManager(runtime.paths, engineCommand()).list();
  if (args.flags.json) {
    out(JSON.stringify({ ...result, clients }, null, 2));
    return 0;
  }
  const account = (result.account ?? {}) as { connected: boolean; needsReauth: boolean; reauthReason: string | null; account: { fullName: string | null; displayName: string | null; region: string } | null; secretStore: string | null };
  const settings = result.settings as { permissions: PermissionLevel };
  out(`${APP_NAME} ${VERSION}`);
  out(`Garmin account   ${account.connected ? `${account.needsReauth ? '⚠ sign-in expired' : '✓ connected'} as ${account.account?.fullName ?? account.account?.displayName ?? 'unknown'} (${account.account?.region})` : '✗ not signed in — run `garmin-connect-mcp login`'}`);
  if (account.needsReauth && account.reauthReason) out(`                 ${account.reauthReason}`);
  out(`Permissions      ${PERMISSION_LABELS[settings.permissions]}`);
  if (account.secretStore) out(`Key storage      ${keyStoreFor(account.secretStore as never, runtime.paths).description}`);
  out(`Data folder      ${runtime.paths.dataDir}`);
  out('AI apps');
  for (const client of clients) {
    const state = client.error ? `⚠ ${client.error}` : client.configured ? (client.upToDate ? '✓ connected' : '⚠ needs repair — run `garmin-connect-mcp connect ' + client.id + '`') : client.installed ? `• installed — run \`garmin-connect-mcp connect ${client.id}\`` : '– not installed';
    out(`  ${client.name.padEnd(26)} ${state}`);
  }
  return 0;
}

async function commandConnect(runtime: Runtime, args: Args): Promise<number> {
  const manager = new ClientManager(runtime.paths, engineCommand());
  const target = args.positional[1];
  if (!target) {
    const clients = await manager.list();
    if (args.flags.json) { out(JSON.stringify(clients, null, 2)); return 0; }
    out('Add Garmin to an AI app with `garmin-connect-mcp connect <app>`, or `connect all` for every installed app:\n');
    for (const client of clients) out(`  ${client.id.padEnd(18)} ${client.name.padEnd(26)} ${client.configured ? 'connected' : client.installed ? 'installed' : 'not installed'}`);
    out('\nOther MCP apps: add this to their MCP settings:');
    out(JSON.stringify(manager.manualConfig(), null, 2));
    return 0;
  }
  const ids = target === 'all' ? (await manager.list()).filter((client) => client.installed).map((client) => client.id) : [target];
  if (!ids.length) { out('No supported AI apps were found on this computer.'); return 1; }
  for (const id of ids) {
    const change = await manager.connect(id);
    out(`${change.name}: ${change.changed ? 'connected' : 'already connected'} (${change.configPath}). ${change.restartHint}`);
  }
  return 0;
}

async function commandConfig(runtime: Runtime, args: Args): Promise<number> {
  const [, action, key, value] = args.positional;
  if (!action || action === 'get') {
    const settings = await runtime.settings.load();
    out(args.flags.json ? JSON.stringify(settings, null, 2) : Object.entries(settings).map(([name, entry]) => `${name.padEnd(20)} ${JSON.stringify(entry)}`).join('\n'));
    return 0;
  }
  if (action !== 'set' || !key || value === undefined) throw new Error('Usage: garmin-connect-mcp config set <key> <value>');
  const patch: SettingsPatch = {};
  switch (key) {
    case 'permissions':
      if (!(PERMISSION_LEVELS as readonly string[]).includes(value)) throw new Error(`permissions must be one of ${PERMISSION_LEVELS.join(', ')}`);
      patch.permissions = value as PermissionLevel;
      break;
    case 'region': patch.region = regionSchema.parse(value); break;
    case 'downloadsDir': patch.downloadsDir = value === 'default' ? null : value; break;
    case 'maxResponseChars': patch.maxResponseChars = Number(value); break;
    case 'rawApi': patch.rawApi = ['true', '1', 'yes', 'on'].includes(value.toLowerCase()); break;
    default: throw new Error('Unknown setting. Use permissions, region, downloadsDir, maxResponseChars or rawApi.');
  }
  const settings = await runtime.settings.update(patch);
  out(`${key} = ${JSON.stringify(settings[key as keyof typeof settings])}`);
  if (runtime.settings.overriddenKeys().includes(key as never)) out('Note: an environment variable currently overrides this setting.');
  return 0;
}

async function commandDoctor(runtime: Runtime): Promise<number> {
  let problems = 0;
  const check = (ok: boolean, label: string, detail: string): void => {
    if (!ok) problems += 1;
    out(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  };
  out(`${APP_NAME} ${VERSION} on ${process.platform} ${process.arch}`);
  const status = await runtime.account.status();
  check(status.connected && !status.needsReauth, 'Garmin sign-in', status.connected ? (status.reauthReason ?? 'saved') : 'not signed in (run `garmin-connect-mcp login`)');
  try {
    const response = await fetch(browserSignIn((await runtime.settings.load()).region).signInUrl, { method: 'GET', signal: AbortSignal.timeout(15_000) });
    check(response.status < 500 && response.status !== 403, 'Garmin sign-in service reachable', `HTTP ${response.status}`);
  } catch {
    check(false, 'Garmin sign-in service reachable', 'no connection');
  }
  if (status.connected) {
    try {
      installComposites();
      const profile = await runtime.client.profile(true);
      check(true, 'Garmin API', `responding for ${profile.fullName ?? profile.displayName}`);
    } catch (error) {
      check(false, 'Garmin API', error instanceof Error ? error.message : 'failed');
    }
  }
  const clients = await new ClientManager(runtime.paths, engineCommand()).list();
  const connected = clients.filter((client) => client.configured);
  check(connected.length > 0, 'AI apps', connected.length ? connected.map((client) => `${client.name}${client.upToDate ? '' : ' (needs repair)'}`).join(', ') : 'none connected (run `garmin-connect-mcp connect`)');
  for (const client of clients.filter((entry) => entry.error)) check(false, client.name, client.error ?? '');
  out(`Data folder: ${runtime.paths.dataDir}`);
  return problems ? 1 : 0;
}

async function commandUpdate(runtime: Runtime, args: Args): Promise<number> {
  const { Updater } = await import('./update/updater.js');
  const updater = new Updater(runtime.paths);
  const check = await updater.check();
  if (check.error) { out(`Could not check for updates: ${check.error}`); return 1; }
  if (!check.available) { out(`You have the latest version (${VERSION}).`); return 0; }
  out(`Version ${check.latestVersion} is available (you have ${VERSION}).`);
  if (check.notes) out(`\n${check.notes.trim()}\n`);
  if (args.flags.check) { out(check.howToUpdate); return 0; }
  if (check.installKind !== 'standalone') { out(check.howToUpdate); return 0; }
  out('Downloading and verifying…');
  const downloaded = await updater.download(check);
  await updater.installStandalone(downloaded.path);
  out(`Updated to ${downloaded.version}. Restart your AI apps to use the new version.`);
  return 0;
}

async function commandApp(runtime: Runtime, args: Args): Promise<number> {
  const action = args.positional[1] ?? '';
  const raw = (await readStdin()).trim();
  let input: unknown = {};
  try {
    input = raw ? JSON.parse(raw) : {};
  } catch {
    out(JSON.stringify({ ok: false, error: { code: 'invalid_input', message: 'stdin must be a JSON object' } }));
    return 0;
  }
  try {
    out(JSON.stringify({ ok: true, result: await runAppAction(action, input, runtime) }));
  } catch (error) {
    log('warn', 'app_action_failed', { action, code: appError(error).code });
    out(JSON.stringify({ ok: false, error: appError(error) }));
  }
  return 0;
}

async function commandServe(runtime: Runtime, args: Args): Promise<number> {
  if (args.flags.http) {
    const { startHttpServer } = await import('./http/server.js');
    await startHttpServer(runtime, {
      port: Number(args.flags.port ?? process.env.PORT ?? 8765),
      host: String(args.flags.host ?? process.env.HOST ?? '127.0.0.1'),
      ...(typeof args.flags['public-url'] === 'string' ? { publicUrl: args.flags['public-url'] } : process.env.PUBLIC_URL ? { publicUrl: process.env.PUBLIC_URL } : {}),
    });
    return -1;
  }
  const settings = await runtime.settings.load();
  const server = createGarminMcpServer(runtime, { rawApi: settings.rawApi });
  await server.connect(new StdioServerTransport());
  log('info', 'stdio_server_started', { version: VERSION });
  // Keeps the sign-in fresh and the desktop app current even if nobody reopens it (see src/update/background.ts).
  const { scheduleBackgroundTasks } = await import('./update/background.js');
  const stopUpdates = scheduleBackgroundTasks(runtime.paths);
  const shutdown = (): void => { stopUpdates(); void server.close().finally(() => process.exit(0)); };
  process.stdin.on('end', shutdown);
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return -1;
}

/**
 * Run hourly by the background agent (macOS LaunchAgent): refresh the Garmin sign-in before it can lapse, and
 * install app updates silently. Quick, quiet, and never signs anyone out on a transient failure.
 */
async function commandKeepalive(runtime: Runtime): Promise<number> {
  setTimeout(() => process.exit(0), 3 * 60_000).unref();
  const { maybeStartBackgroundUpdate } = await import('./update/background.js');
  let session: string;
  try {
    session = await runtime.client.keepAlive();
  } catch (error) {
    session = error instanceof GarminAuthError ? error.code : error instanceof Error ? error.name : 'failed';
    log('warn', 'keepalive_refresh_failed', { code: session, message: error instanceof Error ? error.message : String(error) });
  }
  let update: string;
  try {
    update = await maybeStartBackgroundUpdate(runtime.paths);
  } catch (error) {
    update = 'failed';
    log('warn', 'keepalive_update_failed', { message: error instanceof Error ? error.message : String(error) });
  }
  log('info', 'keepalive', { session, update });
  out(JSON.stringify({ session, update }));
  return 0;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  const command = args.positional[0] ?? (args.flags.version ? 'version' : 'help');
  if (args.flags.help || command === 'help') { out(HELP); return 0; }
  if (command === 'version' || args.flags.version) { out(VERSION); return 0; }
  const mode = command === 'serve' && args.flags.http ? 'remote' : 'local';
  const runtime = createRuntime(mode);
  configureLogging({ logsDir: runtime.paths.logsDir, stderr: command === 'serve' });
  switch (command) {
    case 'serve': return commandServe(runtime, args);
    case 'login': return commandLogin(runtime, args);
    case 'logout':
      await runtime.account.logout();
      out('Signed out. The saved Garmin sign-in was deleted from this computer.');
      return 0;
    case 'status': return commandStatus(runtime, args);
    case 'connect': return commandConnect(runtime, args);
    case 'apps': return commandConnect(runtime, { ...args, positional: ['connect'] });
    case 'disconnect': {
      const id = args.positional[1];
      if (!id) throw new Error('Usage: garmin-connect-mcp disconnect <app|all>');
      const manager = new ClientManager(runtime.paths, engineCommand());
      const ids = id === 'all' ? (await manager.list()).filter((client) => client.configured).map((client) => client.id) : [id];
      for (const target of ids) {
        const change = await manager.disconnect(target);
        out(`${change.name}: ${change.changed ? 'Garmin removed' : 'Garmin was not configured'} (${change.configPath}).`);
      }
      if (!ids.length) out('Garmin is not configured in any AI app.');
      return 0;
    }
    case 'config': return commandConfig(runtime, args);
    case 'doctor': return commandDoctor(runtime);
    case 'update': return commandUpdate(runtime, args);
    case 'keepalive': return commandKeepalive(runtime);
    case 'app': return commandApp(runtime, args);
    case 'access-code': {
      const { showAccessCode } = await import('./http/server.js');
      out(await showAccessCode(runtime, Boolean(args.flags.reset)));
      return 0;
    }
    default:
      out(`Unknown command "${command}".\n`);
      out(HELP);
      return 64;
  }
}
