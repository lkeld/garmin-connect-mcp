import { open, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ensurePrivateDir, isMissing } from './files.js';

export class LockTimeoutError extends Error {
  constructor(name: string) {
    super(`Timed out waiting for the ${name} lock; another Garmin Connect MCP process may be busy`);
    this.name = 'LockTimeoutError';
  }
}

type LockOptions = { timeoutMs?: number; staleMs?: number; pollMs?: number };

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'EPERM');
  }
}

async function isStale(path: string, staleMs: number): Promise<boolean> {
  try {
    const [info, contents] = await Promise.all([stat(path), readFile(path, 'utf8').catch(() => '')]);
    if (Date.now() - info.mtimeMs > staleMs) return true;
    const pid = Number(JSON.parse(contents || '{}').pid);
    return pid > 0 && !processAlive(pid);
  } catch (error) {
    return isMissing(error);
  }
}

/**
 * Cross-process mutual exclusion using an exclusively-created lock file. Several AI
 * apps can run their own server process at the same time, so Garmin token refreshes
 * must be serialized across processes, not just within one.
 */
export async function withFileLock<T>(locksDir: string, name: string, task: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  const { timeoutMs = 30_000, staleMs = 90_000, pollMs = 75 } = options;
  await ensurePrivateDir(locksDir);
  const path = join(locksDir, `${name}.lock`);
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const handle = await open(path, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }));
      } finally {
        await handle.close();
      }
      break;
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'EEXIST')) throw error;
      if (await isStale(path, staleMs)) {
        await rm(path, { force: true }).catch(() => undefined);
        continue;
      }
      if (Date.now() > deadline) throw new LockTimeoutError(name);
      await new Promise((resolve) => setTimeout(resolve, pollMs + Math.floor(Math.random() * pollMs)));
    }
  }
  try {
    return await task();
  } finally {
    await rm(path, { force: true }).catch(() => undefined);
  }
}
