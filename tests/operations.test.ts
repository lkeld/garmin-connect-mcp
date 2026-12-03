import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { permissionAllows } from '../src/garmin/operations.js';
import { fakeRunner, jsonResponse, on, emptyResponse } from './helpers/fakes.js';

describe('operation runtime', () => {
  it('loads and percent-encodes displayName without trusting profile text', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('get_user_summary', { params: { calendarDate: '2026-11-23' } });
    expect(client.displayName).toHaveBeenCalledOnce();
    expect(client.requests[0]).toMatchObject({ path: '/usersummary-service/usersummary/daily/name%2Fwith%20spaces', query: { calendarDate: '2026-11-23' } });
  });

  it('routes merged params into path and query positions', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('get_hrv_data_range', { params: { start: '2026-11-01', end: '2026-11-07' } });
    expect(client.requests[0]?.path).toContain('/2026-11-01/2026-11-07');
  });

  it('applies timezone-aware query defaults and rejects unknown parameters with guidance', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('get_daily_sleep');
    expect(client.requests[0]).toMatchObject({ query: { date: '2026-11-23', nonSleepBufferMinutes: 60 } });
    await expect(runner.run('get_daily_sleep', { params: { unexpected: true } })).rejects.toThrow(/Unknown parameter "unexpected".*Accepted: date/);
  });

  it('derives exact 52-week weight ranges', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('get_weekly_weight');
    expect(client.requests[0]?.path).toBe('/weight-service/weight/weeklyRange/2025-11-25/2026-11-23');
  });

  it('enforces the permission level for semantic writes, including a side-effecting GET', async () => {
    const readOnly = await fakeRunner({ permissions: 'read' });
    const input = { params: { planId: 123, startDate: '2026-12-01' } };
    await expect(readOnly.runner.run('schedule_training_plan', input)).rejects.toThrow(/read-only mode/);
    expect(readOnly.client.requests).toHaveLength(0);
    const writer = await fakeRunner({ permissions: 'write' });
    await writer.runner.run('schedule_training_plan', input);
    expect(writer.client.requests[0]).toMatchObject({ method: 'GET', path: '/trainingplan-service/trainingplan/schedule/123' });
  });

  it('requires full access for permanent deletes but not for reversible removals', async () => {
    const writer = await fakeRunner({ permissions: 'write' });
    await expect(writer.runner.run('delete_activity', { params: { activityId: 5 } })).rejects.toThrow(/Full access/);
    await writer.runner.run('unschedule_workout', { params: { scheduledWorkoutId: 9 } });
    expect(writer.client.requests[0]).toMatchObject({ method: 'DELETE', path: '/workout-service/schedule/9' });
    const full = await fakeRunner({ permissions: 'full' });
    await full.runner.run('delete_activity', { params: { activityId: 5 } });
    expect(full.client.requests[0]).toMatchObject({ method: 'DELETE', path: '/activity-service/activity/5' });
  });

  it('checks that generic tools are used for the matching effect', async () => {
    const { runner } = await fakeRunner();
    await expect(runner.run('delete_activity', { params: { activityId: 5 } }, 'write')).rejects.toThrow(/garmin_delete/);
    await expect(runner.run('get_devices', {}, 'write')).rejects.toThrow(/garmin_read/);
  });

  it('maps permission levels to effects', () => {
    expect(permissionAllows('read', 'read')).toBe(true);
    expect(permissionAllows('read', 'write')).toBe(false);
    expect(permissionAllows('write', 'write')).toBe(true);
    expect(permissionAllows('write', 'delete')).toBe(false);
    expect(permissionAllows('full', 'delete')).toBe(true);
  });

  it('merges settings updates with current nested userData', async () => {
    const { client, runner } = await fakeRunner({
      routes: [
        on('GET', '/userprofile-service/userprofile/user-settings', () => jsonResponse({ userData: { measurementSystem: 'metric', sleepTime: 480 }, other: true })),
        on('PUT', '/userprofile-service/userprofile/user-settings', () => emptyResponse()),
      ],
    });
    await runner.run('update_user_settings', { body: { userData: { measurementSystem: 'statute' } } });
    expect(client.requests.at(-1)).toMatchObject({ method: 'PUT', body: { userData: { measurementSystem: 'statute', sleepTime: 480 }, other: true } });
  });

  it('chunks binary downloads in remote mode without exceeding tool output limits', async () => {
    const { runner } = await fakeRunner({ routes: [() => ({ status: 200, contentType: 'application/octet-stream', buffer: Buffer.alloc(200_000, 7) })] });
    const result = await runner.run('download_activity.gpx', { params: { activityId: 10 }, maxBytes: 96 * 1024 });
    const download = result.download as { nextOffset: number | null; base64: string };
    expect(download.nextOffset).not.toBeNull();
    expect(JSON.stringify(result).length).toBeLessThan(40_000);
    expect(download.base64.length).toBe(Math.ceil((download.nextOffset ?? 0) / 3) * 4);
  });

  it('saves downloads to a file in local mode', async () => {
    const { runner, paths } = await fakeRunner({ mode: 'local', routes: [() => ({ status: 200, contentType: 'application/octet-stream', buffer: Buffer.from('gpx-bytes'), filename: 'activity_10.gpx' })] });
    const result = await runner.run('download_activity.gpx', { params: { activityId: 10 } });
    const download = result.download as { savedTo: string; bytes: number };
    expect(download.savedTo.startsWith(paths.downloadsDir)).toBe(true);
    expect(download.bytes).toBe(9);
    expect(await readFile(download.savedTo, 'utf8')).toBe('gpx-bytes');
  });

  it('rejects local file paths for uploads in remote mode', async () => {
    const { runner } = await fakeRunner({ mode: 'remote' });
    await expect(runner.run('upload_activity', { filePath: '/etc/passwd' })).rejects.toThrow(/only available when the server runs on your computer/);
  });

  it('selects requested top-level fields', async () => {
    const { runner } = await fakeRunner({ routes: [() => jsonResponse({ a: 1, b: 2, c: 3 })] });
    const result = await runner.run('get_devices', { fields: ['a', 'c'] });
    expect(result.data).toEqual({ a: 1, c: 3 });
  });

  it('requires full access for writes whose body removes data', async () => {
    const writer = await fakeRunner({ permissions: 'write' });
    const deleting = { body: { mealDate: '2026-12-03', foodLogItems: [{ logId: 'L1', action: 'DELETE' }] } };
    await expect(writer.runner.run('log_food', deleting)).rejects.toThrow(/removes logged food.*Full access/);
    await expect(writer.runner.run('set_bulk_activity_privacy', { body: { updates: { all: 'private' } } })).rejects.toThrow(/every matching past activity/);
    await writer.runner.run('log_food', { body: { mealDate: '2026-12-03', foodLogItems: [{ action: 'ADD', foodId: 'F1' }] } });
    expect(writer.client.requests.at(-1)).toMatchObject({ method: 'PUT', path: '/nutrition-service/food/logs' });
    const full = await fakeRunner({ permissions: 'full' });
    await full.runner.run('log_food', deleting);
    expect(full.client.requests).toHaveLength(1);
  });

  it('sends the extra headers some web-app operations need', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('update_golf_scorecard', { params: { scorecardId: 9 }, body: { operations: [{ op: 'replace', path: '/excludeFromStats', value: true }] } });
    expect(client.requests[0]).toMatchObject({ method: 'PATCH', headers: { 'Content-Type': 'application/json-patch+json', 'json-response-body': 'false' } });
  });

  it('uploads photos with an image MIME type and rejects non-images', async () => {
    const { client, runner } = await fakeRunner();
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64');
    await runner.run('upload_activity_image', { params: { activityId: 7 }, fileBase64: jpeg, filename: 'finish.jpg' });
    const form = client.requests[0]?.formData as FormData;
    expect((form.get('file') as File).type).toBe('image/jpeg');
    await expect(runner.run('upload_activity_image', { params: { activityId: 7 }, fileBase64: jpeg, filename: 'run.fit' })).rejects.toThrow(/\.jpg/);
  });

  it('forwards a body for deletes that need one', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('delete_food_logs', { params: { date: '2026-12-03' }, body: { logIds: ['L1'] } }, 'delete');
    expect(client.requests[0]).toMatchObject({ method: 'DELETE', path: '/nutrition-service/food/logs/2026-12-03', body: { logIds: ['L1'] } });
  });
});
