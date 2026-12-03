import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerMode } from '../../src/garmin/operations.js';
import { createRuntime } from '../../src/runtime.js';
// @ts-expect-error -- plain ESM helper without type declarations
import { createFakeGarmin } from '../../scripts/fake-garmin.mjs';

export type FakeGarmin = {
  state: {
    requests: { method: string; host: string; path: string; query: Record<string, string>; body: string; headers: Record<string, string | string[] | undefined> }[];
    issued: number;
    refreshes: number;
    revokedRefresh: Set<string>;
    rejectTicketForClients: Set<string>;
    failNextApiWith401: number;
    accessTtl: number;
    validAccess: Set<string>;
    mfaCode: string;
  };
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
};

export function fakeGarmin(options: { rejectTicketForClients?: string[]; accessTtl?: number } = {}): FakeGarmin {
  return createFakeGarmin(options) as FakeGarmin;
}

/** Point every Garmin request in this process at the fake server. */
export function useFakeOrigin(origin: string): void {
  process.env.GARMIN_MCP_TEST_MODE = '1';
  process.env.GARMIN_MCP_TEST_ORIGIN = origin;
}

export async function testRuntime(mode: RunnerMode = 'local', extraEnv: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'garmin-mcp-rt-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GARMIN_MCP_HOME: join(home, 'data'),
    GARMIN_MCP_DOWNLOADS: join(home, 'downloads'),
    GARMIN_MCP_SECRET_STORE: 'file',
    ...extraEnv,
  };
  return { runtime: createRuntime(mode, env), env, home };
}
