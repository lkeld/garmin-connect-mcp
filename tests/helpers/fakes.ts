import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { GarminClient, GarminRequest, GarminResponse } from '../../src/garmin/client.js';
import { OperationRunner, type RunnerMode } from '../../src/garmin/operations.js';
import { resolvePaths, type AppPaths } from '../../src/platform/paths.js';
import type { PermissionLevel, Settings, SettingsStore } from '../../src/settings.js';

export const jsonResponse = (value: unknown, status = 200, contentType = 'application/json'): GarminResponse => ({
  status,
  contentType,
  buffer: value === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(value)),
});

export const emptyResponse = (status = 204): GarminResponse => ({ status, contentType: 'application/json', buffer: Buffer.alloc(0) });

export type Route = (request: GarminRequest) => GarminResponse | Promise<GarminResponse> | undefined;

/**
 * A fake GarminClient. `routes` are consulted in order; the first one that returns a
 * response wins. Unmatched requests return `{ ok: true }`. Every request is recorded.
 */
export function fakeClient(options: { routes?: Route[]; today?: string; timeZone?: string; displayName?: string; profileId?: number; region?: 'global' | 'china' } = {}) {
  const requests: GarminRequest[] = [];
  const client = {
    requests,
    request: vi.fn(async (request: GarminRequest): Promise<GarminResponse> => {
      requests.push(request);
      for (const route of options.routes ?? []) {
        const response = await route(request);
        if (response) return response;
      }
      return jsonResponse({ ok: true });
    }),
    today: vi.fn(async () => options.today ?? '2026-11-23'),
    timeZone: vi.fn(async () => options.timeZone ?? 'Australia/Brisbane'),
    displayName: vi.fn(async () => options.displayName ?? 'name/with spaces'),
    profile: vi.fn(async () => ({ subject: 'profile:42', profileId: options.profileId ?? 42, displayName: options.displayName ?? 'name/with spaces', fetchedAt: new Date().toISOString() })),
    region: vi.fn(async () => options.region ?? 'global'),
    getJson: vi.fn(async () => null),
  };
  return client as typeof client & GarminClient;
}

export function fakeSettings(overrides: Partial<Settings> = {}): SettingsStore {
  const settings: Settings = {
    version: 1,
    permissions: 'full' as PermissionLevel,
    region: 'global',
    secretStore: null,
    maxResponseChars: 40_000,
    rawApi: false,
    downloadsDir: null,
    onboardingCompleted: true,
    ...overrides,
  };
  return {
    load: async () => settings,
    stored: async () => settings,
    update: async (patch: Partial<Settings>) => Object.assign(settings, patch),
    overriddenKeys: () => [],
  } as unknown as SettingsStore;
}

export async function tempPaths(): Promise<AppPaths> {
  const home = await mkdtemp(join(tmpdir(), 'garmin-mcp-test-'));
  return resolvePaths({ env: { GARMIN_MCP_HOME: join(home, 'data'), GARMIN_MCP_DOWNLOADS: join(home, 'downloads') }, platform: process.platform, home });
}

export async function fakeRunner(options: { routes?: Route[]; permissions?: PermissionLevel; mode?: RunnerMode; today?: string } = {}) {
  const client = fakeClient({ ...(options.routes ? { routes: options.routes } : {}), ...(options.today ? { today: options.today } : {}) });
  const paths = await tempPaths();
  const runner = new OperationRunner(client, fakeSettings({ permissions: options.permissions ?? 'full' }), { mode: options.mode ?? 'remote', paths });
  return { client, runner, paths };
}

/** Route helper: match by method and a path substring or regular expression. */
export function on(method: string, path: string | RegExp, respond: (request: GarminRequest) => GarminResponse | Promise<GarminResponse>): Route {
  return (request) => {
    const requestMethod = request.method ?? 'GET';
    const matches = typeof path === 'string' ? request.path.includes(path) : path.test(request.path);
    return requestMethod === method && matches ? respond(request) : undefined;
  };
}
