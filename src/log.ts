import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';

type Level = 'info' | 'warn' | 'error';

const MAX_LOG_BYTES = 1_000_000;
let directory: string | null = null;
let echoToStderr = true;

/**
 * Minimal structured logger. In stdio mode stdout belongs to the MCP protocol, so logs go
 * to stderr (shown in the AI app's MCP logs) and to a small rotating file that the desktop
 * apps show under Diagnostics. Never log tokens, passwords or Garmin response bodies.
 */
export function configureLogging(options: { logsDir: string; stderr?: boolean }): void {
  directory = options.logsDir;
  echoToStderr = options.stderr ?? true;
}

export function log(level: Level, event: string, detail?: Record<string, unknown>): void {
  const entry = { time: new Date().toISOString(), level, event, ...(detail ?? {}) };
  const line = JSON.stringify(entry);
  if (echoToStderr) process.stderr.write(`${line}\n`);
  if (!directory) return;
  const file = join(directory, 'garmin-connect-mcp.log');
  void (async () => {
    try {
      await mkdir(directory as string, { recursive: true, mode: 0o700 });
      const info = await stat(file).catch(() => null);
      if (info && info.size > MAX_LOG_BYTES) await rename(file, `${file}.1`).catch(() => undefined);
      await appendFile(file, `${line}\n`, { mode: 0o600 });
    } catch { /* logging must never break the server */ }
  })();
}

export async function recentLogLines(logsDir: string, count = 80): Promise<string[]> {
  try {
    const text = await readFile(join(logsDir, 'garmin-connect-mcp.log'), 'utf8');
    return text.trim().split('\n').slice(-count);
  } catch {
    return [];
  }
}
