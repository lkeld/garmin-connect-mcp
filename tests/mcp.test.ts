import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGarminMcpServer } from '../src/mcp/server.js';
import type { Runtime } from '../src/runtime.js';
import { fakeGarmin, testRuntime, useFakeOrigin, type FakeGarmin } from './helpers/runtime.js';

let fake: FakeGarmin;

beforeAll(async () => {
  fake = fakeGarmin();
  useFakeOrigin(await fake.listen());
});
afterAll(async () => { await fake.close(); });

async function connect(runtime: Runtime) {
  const server = createGarminMcpServer(runtime);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { type: string; text: string }[])[0]?.text ?? '';
    return { isError: Boolean(result.isError), text, json: (() => { try { return JSON.parse(text) as Record<string, any>; } catch { return null; } })() };
  };
  return { client, call };
}

async function signedIn(permissions: 'read' | 'write' | 'full' = 'full') {
  const { runtime } = await testRuntime('local');
  await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
  await runtime.settings.update({ permissions });
  return runtime;
}

describe('MCP server end to end', () => {
  it('lists tools with safety annotations and compact schemas', async () => {
    const { runtime } = await testRuntime('local');
    const { client } = await connect(runtime);
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(tools.length).toBeGreaterThanOrEqual(30);
    expect(tools.every((tool) => /^[a-z][a-z0-9_]{0,51}$/.test(tool.name) && (tool.description?.length ?? 0) > 20)).toBe(true);
    expect(tools.every((tool) => JSON.stringify(tool.inputSchema).length < 5000)).toBe(true);
    expect(byName.garmin_daily_overview?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.garmin_delete?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.garmin_create_workout?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it('explains how to sign in when Garmin is not connected', async () => {
    const { runtime } = await testRuntime('local');
    const { call } = await connect(runtime);
    const overview = await call('garmin_daily_overview');
    expect(overview.isError).toBe(true);
    expect(overview.text).toMatch(/not connected yet.*sign in/i);
    expect((await call('garmin_status')).json).toMatchObject({ connected: false, needsSignIn: true });
  });

  it('answers health and activity questions with compact data', async () => {
    const { call } = await connect(await signedIn());
    const overview = await call('garmin_daily_overview', { date: '2026-12-02' });
    expect(overview.json?.summary).toMatchObject({ totalSteps: 8421, restingHeartRate: 52 });
    expect(overview.text).not.toContain('someNull');
    const activities = await call('garmin_list_activities', { limit: 5 });
    expect(activities.json?.activities[0]).toMatchObject({ activityId: 9001, name: 'Morning Run', type: 'running', distanceKm: 10.01, durationMin: 49.3, avgHr: 148, avgPacePerKm: '4:55' });
  });

  it('creates, verifies, schedules and sends a workout in one call', async () => {
    const { call } = await connect(await signedIn('write'));
    const result = await call('garmin_create_workout', {
      name: 'Tempo Tuesday', sport: 'running',
      steps: [
        { kind: 'warmup', duration: '10:00' },
        { kind: 'interval', duration: '20:00', target: { type: 'pace', min: '4:40', max: '4:30', unit: 'km' } },
        { kind: 'cooldown', lapButton: true },
      ],
      scheduleDate: '2026-12-08',
      sendToDevice: true,
    });
    expect(result.isError).toBe(false);
    expect(result.json).toMatchObject({ created: true, workoutId: 777, steps: 3, verification: { ok: true }, scheduled: { date: '2026-12-08', scheduledWorkoutId: 555 }, sentToDevice: { deviceId: 3456789012, queued: true } });
    const message = (fake.state as unknown as { lastDeviceMessage: Record<string, unknown>[] }).lastDeviceMessage[0];
    expect(message).toMatchObject({ messageUrl: 'workout-service/workout/FIT/777', messageType: 'workouts', fileType: 'FIT', metaDataId: 777 });
    const readable = await call('garmin_get_workout', { workoutId: 777 });
    expect(readable.json?.steps[1]).toMatchObject({ kind: 'interval', duration: '20:00', target: { type: 'pace', min: '4:40', max: '4:30' } });
  });

  it('gives actionable validation errors for bad workout specs', async () => {
    const { call } = await connect(await signedIn('write'));
    const bad = await call('garmin_create_workout', { name: 'x', sport: 'running', steps: [{ kind: 'sprint', duration: '1:00' }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Invalid input: steps\.0/);
  });

  it('enforces permissions with instructions to change them', async () => {
    const { call } = await connect(await signedIn('read'));
    const denied = await call('garmin_log_hydration', { amount: 500 });
    expect(denied.isError).toBe(true);
    expect(denied.text).toMatch(/read-only mode.*Read & write/);
  });

  it('logs data through the friendly logging tools', async () => {
    const { call } = await connect(await signedIn('write'));
    const before = fake.state.requests.length;
    expect((await call('garmin_log_weight', { weight: 72.4 })).json).toMatchObject({ logged: true, weight: '72.4 kg' });
    const request = fake.state.requests.slice(before).find((entry) => entry.path === '/weight-service/user-weight');
    expect(JSON.parse(request?.body ?? '{}')).toMatchObject({ unitKey: 'kg', value: 72.4, sourceType: 'MANUAL' });
  });

  it('saves downloads to the Downloads/Garmin folder in local mode', async () => {
    const runtime = await signedIn();
    const { call } = await connect(runtime);
    const download = await call('garmin_download', { operation: 'download_activity.gpx', params: { activityId: 9001 } });
    expect(download.json?.savedTo).toMatch(/activity_9001\.gpx$/);
    expect(await readFile(download.json?.savedTo, 'utf8')).toBe('<gpx></gpx>');
  });

  it('finds and describes catalog operations for everything else', async () => {
    const { runtime } = await testRuntime('local');
    const { call } = await connect(runtime);
    const found = await call('garmin_find_operations', { search: 'food search' });
    expect(found.json?.operations.map((operation: { id: string }) => operation.id)).toContain('search_foods');
    const described = await call('garmin_describe_operation', { operation: 'add_weigh_in' });
    expect(described.json).toMatchObject({ effect: 'write', useTool: 'garmin_write', arguments: { weight: expect.any(String) } });
  });
});
