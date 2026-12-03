import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { AccountService } from './account.js';
import { GarminClient } from './garmin/client.js';
import { OperationRunner, type RunnerMode } from './garmin/operations.js';
import { AccountVault } from './garmin/vault.js';
import type { ToolContext } from './mcp/context.js';
import { resolvePaths } from './platform/paths.js';
import { SettingsStore } from './settings.js';

export type Runtime = ToolContext;

export function createRuntime(mode: RunnerMode, env: NodeJS.ProcessEnv = process.env): Runtime {
  const paths = resolvePaths({ env });
  const settings = new SettingsStore(paths, env);
  const vault = new AccountVault(paths, settings, env);
  const client = new GarminClient(paths, vault);
  const account = new AccountService(paths, settings, vault, client);
  const runner = new OperationRunner(client, settings, { mode, paths });
  return { paths, settings, vault, client, account, runner, mode };
}

/**
 * True when running as a single-file executable built with `bun build --compile`: the entry point lives in
 * Bun's virtual filesystem (`/$bunfs/root/…` on macOS/Linux, `B:/~BUN/root/…` or `B:\\~BUN\\root\\…` on Windows).
 */
export function isCompiledBinary(entry: string = process.argv[1] ?? ''): boolean {
  const normalized = entry.replace(/\\/g, '/');
  return normalized.startsWith('/$bunfs/') || /^[A-Za-z]:\/~BUN\//.test(normalized);
}

/**
 * Windows 8.3 short form of a path (e.g. C:\\Users\\JOHNSM~1\\...). Some AI apps (Cline, Roo Code)
 * start servers through a shell without quoting, which breaks paths that contain spaces.
 */
export function windowsShortPath(path: string): string {
  if (process.platform !== 'win32' || !/\s/.test(path)) return path;
  const result = spawnSync('cmd.exe', ['/d', '/s', '/c', `for %I in ("${path}") do @echo %~sI`], { encoding: 'utf8', windowsHide: true, timeout: 5_000 });
  const short = result.status === 0 ? result.stdout.trim().split(/\r?\n/).pop()?.trim() : undefined;
  return short && !/\s/.test(short) ? short : path;
}

/** How AI apps should launch this server (`command` + `args`). */
export function engineCommand(env: NodeJS.ProcessEnv = process.env): { command: string; args: string[] } {
  const override = env.GARMIN_MCP_COMMAND?.trim();
  if (override) return { command: windowsShortPath(override), args: ['serve'] };
  if (isCompiledBinary()) return { command: windowsShortPath(process.execPath), args: ['serve'] };
  let script = process.argv[1] ?? '';
  try { script = realpathSync(script); } catch { /* keep as-is */ }
  if (/\.ts$/.test(script)) {
    // Development: run through tsx so the source tree works without a build.
    return { command: process.execPath, args: ['--import', 'tsx', script, 'serve'] };
  }
  return { command: process.execPath, args: [script, 'serve'] };
}
