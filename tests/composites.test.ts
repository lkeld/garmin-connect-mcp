import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENDPOINT_MAP } from '../src/garmin/catalog.js';
import { GarminApiError, type GarminRequest } from '../src/garmin/client.js';
import { COMPOSITES, encodeBodyCompositionFit, fitCrc, installComposites } from '../src/garmin/composites.js';
import { compositeFor } from '../src/garmin/operations.js';
import { emptyResponse, fakeRunner, jsonResponse, on, type Route } from './helpers/fakes.js';

beforeAll(() => installComposites());
afterEach(() => vi.useRealTimers());

/** Freeze only Date so async file-system helpers keep working. */
function freezeClock(iso: string): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

const line = (request: GarminRequest): string => `${request.method ?? 'GET'} ${request.path}`;
const hex = (text: string): Uint8Array => Uint8Array.from(text.trim().split(/\s+/).map((byte) => Number.parseInt(byte, 16)));

/** Independent bitwise CRC-16/ARC (poly 0xA001 reflected), which the FIT nibble table implements. */
function crc16Arc(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

const DISPLAY = 'name%2Fwith%20spaces';

describe('composite registry', () => {
  it('registers only catalog operations, each with documented arguments', () => {
    for (const [id, spec] of Object.entries(COMPOSITES)) {
      expect(ENDPOINT_MAP[id], id).toBeDefined();
      expect(compositeFor(id)).toBe(spec);
      for (const [name, text] of Object.entries(spec.arguments ?? {})) expect(text.length, `${id}.${name}`).toBeGreaterThan(10);
    }
  });

  it('rejects unknown argument names and raw list bodies with guidance', async () => {
    const { client, runner } = await fakeRunner();
    await expect(runner.run('add_weigh_in', { params: { weightKg: 70 } })).rejects.toThrow(/Unknown argument "weightKg" for add_weigh_in\. Accepted: weight, unit, date, time, timestamp/);
    await expect(runner.run('push_workout_to_device', { body: [{ deviceId: 1 }] })).rejects.toThrow(/takes named arguments, not a raw list body/);
    expect(client.requests).toHaveLength(0);
  });

  it('accepts aliases, rejects conflicting duplicates, and parses JSON-string bodies', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('schedule_workout', { params: { workoutId: '12' }, body: '{"calendarDate":"2026-11-28"}' });
    expect(client.requests[0]).toMatchObject({ method: 'POST', path: '/workout-service/schedule/12', body: { date: '2026-11-28' } });
    await expect(runner.run('schedule_workout', { params: { workoutId: 12, date: '2026-11-28', calendarDate: '2026-11-29' } })).rejects.toThrow(/same argument/);
  });

  it('accepts every documented example without argument errors', async () => {
    freezeClock('2026-11-23T00:00:00Z');
    for (const [id, spec] of Object.entries(COMPOSITES)) {
      if (!spec.example) continue;
      const { runner } = await fakeRunner({ routes: [() => jsonResponse({ workoutName: 'Example', userDeviceId: 1 })] });
      const failure = await runner.run(id, { params: spec.example }).then(() => '', (error: Error) => error.message);
      expect(failure, id).not.toMatch(/Unknown argument|named arguments|Missing required argument|must be|must include|Pass /);
    }
  });

  it('still enforces the permission level before composite logic runs', async () => {
    const { client, runner } = await fakeRunner({ permissions: 'read' });
    await expect(runner.run('add_weigh_in', { params: { weight: 70 } })).rejects.toThrow(/read-only mode/);
    expect(client.requests).toHaveLength(0);
  });
});

describe('activity reads', () => {
  it('get_last_activity returns the last item of a one-activity page', async () => {
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/activitylist-service/activities/search/activities', () => jsonResponse([{ activityId: 9 }]))] });
    expect((await runner.run('get_last_activity')).data).toEqual({ activityId: 9 });
    expect(client.requests[0]).toMatchObject({ path: '/activitylist-service/activities/search/activities', query: { start: 0, limit: 1 } });
  });

  it('get_last_activity handles the activityList shape and empty accounts', async () => {
    const wrapped = await fakeRunner({ routes: [() => jsonResponse({ activityList: [{ activityId: 1 }, { activityId: 2 }] })] });
    expect((await wrapped.runner.run('get_last_activity')).data).toEqual({ activityId: 2 });
    const empty = await fakeRunner({ routes: [() => jsonResponse([])] });
    expect((await empty.runner.run('get_last_activity')).data).toBeNull();
  });

  it('get_activities_by_date pages by 20 until an empty page', async () => {
    const pages = [Array.from({ length: 20 }, (_, i) => ({ activityId: i })), Array.from({ length: 5 }, (_, i) => ({ activityId: 20 + i })), []];
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse(pages.shift())] });
    const result = await runner.run('get_activities_by_date', { params: { startDate: '2026-03-01', endDate: '2026-03-31', activityType: 'running' } });
    expect(result.data).toHaveLength(25);
    expect(client.requests.map((request) => request.query?.start)).toEqual([0, 20, 40]);
    expect(client.requests[2]?.query).toEqual({ startDate: '2026-03-01', start: 40, limit: 20, endDate: '2026-03-31', activityType: 'running' });
  });

  it('get_activities_by_date stops a server that never returns an empty page', async () => {
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse([{ activityId: 1 }])] });
    await expect(runner.run('get_activities_by_date', { params: { startDate: '2026-03-01' } })).rejects.toThrow(/Stopped after 50 pages/);
    expect(client.requests).toHaveLength(50);
    expect(client.requests[0]?.query).not.toHaveProperty('endDate');
  });

  it('get_activity_images reads metadataDTO.activityImages', async () => {
    const images = [{ imageId: 'a', url: 'https://example/a.jpg' }];
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse({ metadataDTO: { activityImages: images } })] });
    expect((await runner.run('get_activity_images', { params: { activityId: 77 } })).data).toEqual(images);
    expect(client.requests[0]?.path).toBe('/activity-service/activity/77');
    const bare = await fakeRunner({ routes: [() => jsonResponse({ activityId: 77 })] });
    expect((await bare.runner.run('get_activity_images', { params: { activityId: 77 } })).data).toEqual([]);
  });

  it('get_adjacent_activities combines /prev and /next', async () => {
    const { client, runner } = await fakeRunner({ routes: [on('GET', /\/prev$/, () => jsonResponse({ activityId: 1 })), on('GET', /\/next$/, () => emptyResponse())] });
    expect((await runner.run('get_adjacent_activities', { params: { activityId: 42 } })).data).toEqual({ previous: 1, next: null });
    expect(client.requests.map(line)).toEqual(['GET /activity-service/activity/42/prev', 'GET /activity-service/activity/42/next']);
  });
});

describe('activity edits', () => {
  it('update_activity sends the changed fields plus the string activityId', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('update_activity', { params: { activityId: 5 }, body: { activityName: 'Tempo', eventTypeDTO: { typeKey: 'race' } } });
    expect(client.requests[0]).toMatchObject({ method: 'PUT', path: '/activity-service/activity/5', body: { activityName: 'Tempo', eventTypeDTO: { typeKey: 'race' }, activityId: '5' } });
    // An activity object pasted into the body keeps its old id; the explicit parameter wins.
    await runner.run('update_activity', { params: { activityId: 5 }, body: { activityId: 6, description: 'x' } });
    expect(client.requests[1]).toMatchObject({ path: '/activity-service/activity/5', body: { description: 'x', activityId: '5' } });
    await expect(runner.run('update_activity', { params: { activityId: 5 } })).rejects.toThrow(/at least one activity field/);
  });

  it('set_activity_name, description and favorite build the Python bodies', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('set_activity_name', { params: { activityId: '7', title: 'Long run' } });
    await runner.run('set_activity_description', { params: { activityId: 7, description: '' } });
    await runner.run('set_activity_favorite', { params: { activityId: 7, favorite: false } });
    expect(client.requests.map((request) => request.body)).toEqual([
      { activityId: '7', activityName: 'Long run' },
      { activityId: '7', description: '' },
      { activityId: '7', metadataDTO: { favorite: false } },
    ]);
    await expect(runner.run('set_activity_name', { params: { activityId: 1.5, name: 'x' } })).rejects.toThrow(/whole number/);
  });

  it('set_activity_type looks up typeId and parentTypeId from the type key', async () => {
    const { client, runner } = await fakeRunner({
      routes: [on('GET', '/activity-service/activity/activityTypes', () => jsonResponse([{ typeId: 1, typeKey: 'running', parentTypeId: 17 }, { typeId: 6, typeKey: 'trail_running', parentTypeId: 1 }]))],
    });
    await runner.run('set_activity_type', { params: { activityId: 9, typeKey: 'Trail_Running' } });
    expect(client.requests[1]).toMatchObject({ method: 'PUT', path: '/activity-service/activity/9', body: { activityId: '9', activityTypeDTO: { typeId: 6, typeKey: 'trail_running', parentTypeId: 1 } } });
    await runner.run('set_activity_type', { params: { activityId: 9, typeKey: 'running', typeId: 1, parentTypeId: 17 } });
    expect(client.requests).toHaveLength(3);
    await expect(runner.run('set_activity_type', { params: { activityId: 9, typeKey: 'flying' } })).rejects.toThrow(/Unknown activity type "flying"/);
  });

  it('create_manual_activity builds the private activity body (km -> m, minutes -> s)', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('create_manual_activity', { params: { activityType: 'running', name: 'Treadmill', date: '2026-11-20', time: '06:15', distanceKm: 5.2, durationMinutes: 31.5 } });
    expect(client.requests[0]).toEqual({
      method: 'POST', path: '/activity-service/activity', query: {},
      body: {
        activityTypeDTO: { typeKey: 'running' },
        accessControlRuleDTO: { typeId: 2, typeKey: 'private' },
        timeZoneUnitDTO: { unitKey: 'Australia/Brisbane' },
        activityName: 'Treadmill',
        metadataDTO: { autoCalcCalories: true },
        summaryDTO: { startTimeLocal: '2026-11-20T06:15:00.000', distance: 5200, duration: 1890 },
      },
    });
  });

  it('create_manual_activity accepts startTime, metres, seconds and an explicit timezone', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('create_manual_activity', { body: { typeKey: 'resort_skiing', activityName: 'Skiing', startTime: '2026-01-10T09:00', distanceMeters: 12000, durationSeconds: 7200, timeZone: 'Europe/Paris' } });
    expect(client.requests[0]?.body).toMatchObject({ activityTypeDTO: { typeKey: 'resort_skiing' }, timeZoneUnitDTO: { unitKey: 'Europe/Paris' }, summaryDTO: { startTimeLocal: '2026-01-10T09:00:00.000', distance: 12000, duration: 7200 } });
    await runner.run('create_manual_activity', { body: { activityType: 'strength_training', name: 'Gym', time: '17:00', durationMinutes: 40, durationSeconds: null } });
    expect(client.requests[1]?.body).toMatchObject({ summaryDTO: { startTimeLocal: '2026-11-23T17:00:00.000', distance: 0, duration: 2400 } });
    await expect(runner.run('create_manual_activity', { body: { activityType: 'running', name: 'x', time: '07:00', durationMinutes: 5, durationSeconds: 300 } })).rejects.toThrow(/not both/);
    await expect(runner.run('create_manual_activity', { body: { activityType: 'running', name: 'x', startTime: '2026-01-10T09:00Z', durationMinutes: 5 } })).rejects.toThrow(/without an offset/);
    await expect(runner.run('create_manual_activity', { body: { activityType: 'running', name: 'x', date: '2026-01-10', durationMinutes: 5 } })).rejects.toThrow(/date and time/);
    await expect(runner.run('create_manual_activity', { body: { activityType: 'running', name: 'x', startTime: '2026-01-10T09:00', durationMinutes: 5, timeZone: 'Mars/Base' } })).rejects.toThrow(/IANA timezone/);
  });
});

describe('achievements and goals', () => {
  it('get_in_progress_badges filters both lists and lets available badges win by badgeId', async () => {
    const earned = [
      { badgeId: 1, badgeProgressValue: 5, badgeTargetValue: 10 },
      { badgeId: 2, badgeProgressValue: 10, badgeTargetValue: 10, badgeLimitCount: null },
      { badgeId: 3, badgeProgressValue: 0, badgeTargetValue: 10 },
    ];
    const available = [
      { badgeId: 1, badgeProgressValue: 6, badgeTargetValue: 10, source: 'available' },
      { badgeId: 4, badgeProgressValue: 10, badgeTargetValue: 10, badgeLimitCount: 3, badgeEarnedNumber: 1 },
      { badgeId: 5, badgeProgressValue: 10, badgeTargetValue: 10, badgeLimitCount: 1, badgeEarnedNumber: 1 },
    ];
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/badge/earned', () => jsonResponse(earned)), on('GET', '/badge/available', () => jsonResponse(available))] });
    const result = await runner.run('get_in_progress_badges');
    expect((result.data as Array<{ badgeId: number }>).map((badge) => badge.badgeId)).toEqual([1, 4]);
    expect((result.data as Array<{ source?: string }>)[0]?.source).toBe('available');
    expect(client.requests[1]).toMatchObject({ path: '/badge-service/badge/available', query: { showExclusiveBadge: true } });
  });

  it('get_goals pages until empty and sends the Sec-Fetch-Site header', async () => {
    const pages = [Array.from({ length: 30 }, (_, i) => ({ goalId: i })), Array.from({ length: 10 }, (_, i) => ({ goalId: 30 + i })), []];
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse(pages.shift())] });
    const result = await runner.run('get_goals');
    expect(result.data).toHaveLength(40);
    expect(client.requests.map((request) => request.query?.start)).toEqual([1, 31, 61]);
    expect(client.requests[0]).toMatchObject({ path: '/goal-service/goal/goals', query: { status: 'active', start: 1, limit: 30, sortOrder: 'asc' }, headers: { 'Sec-Fetch-Site': 'same-origin' } });
    await expect(runner.run('get_goals', { params: { status: 'someday' } })).rejects.toThrow(/status must be one of active, future, past/);
    await expect(runner.run('get_goals', { params: { start: 0 } })).rejects.toThrow(/positive integer/);
  });

  it('set_daily_goal dashes the goal type in the path except WEIGHT_GRAMS', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('set_daily_goal', { params: { goalType: 'floors_climbed', value: 12 } });
    expect(client.requests[0]).toMatchObject({ method: 'PUT', path: '/goal-service/goal/user/effective/floors-climbed/2026-11-23', body: { goalValue: 12, goalType: 'FLOORS_CLIMBED' } });
    await runner.run('set_daily_goal', { params: { goalType: 'WEIGHT_GRAMS', goalValue: 80000, date: '2026-10-01' } });
    expect(client.requests[1]?.path).toBe('/goal-service/goal/user/effective/WEIGHT_GRAMS/2026-10-01');
    await expect(runner.run('set_daily_goal', { params: { goalType: 'FLOORS_CLIMBED', value: 0 } })).rejects.toThrow(/positive/);
  });

  it('set_steps_goal merges into the current goal object (manual and automatic)', async () => {
    const current = { deviceGoal: 7000, userGoal: 0, userGoalCategory: 'my-auto', goalType: 'STEPS' };
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/wellness-goals/consolidated/steps/', () => jsonResponse(current))] });
    await runner.run('set_steps_goal', { params: { steps: 9000 } });
    expect(client.requests.map(line)).toEqual(['GET /wellness-service/wellness/wellness-goals/consolidated/steps/2026-11-23', 'PUT /wellness-service/wellness/wellness-goals/consolidated/steps/2026-11-23']);
    expect(client.requests[1]?.body).toEqual({ deviceGoal: 7000, userGoal: 9000, userGoalCategory: 'manual', goalType: 'STEPS' });
    await runner.run('set_steps_goal', { params: { steps: null, date: '2026-12-01' } });
    expect(client.requests[3]).toMatchObject({ path: '/wellness-service/wellness/wellness-goals/consolidated/steps/2026-12-01', body: { userGoal: 0, userGoalCategory: 'my-auto', deviceGoal: 7000 } });
    await expect(runner.run('set_steps_goal', {})).rejects.toThrow(/steps is required/);
  });
});

describe('body composition and weight', () => {
  it('get_stats_and_body merges totalAverage into the daily summary', async () => {
    const { client, runner } = await fakeRunner({
      routes: [
        on('GET', '/usersummary-service/usersummary/daily/', () => jsonResponse({ totalSteps: 9000, calendarDate: '2026-11-23' })),
        on('GET', '/weight-service/weight/dateRange', () => jsonResponse({ totalAverage: { weight: 72400, bmi: 22.1 } })),
      ],
    });
    expect((await runner.run('get_stats_and_body')).data).toEqual({ totalSteps: 9000, calendarDate: '2026-11-23', weight: 72400, bmi: 22.1 });
    expect(client.requests[0]).toMatchObject({ path: `/usersummary-service/usersummary/daily/${DISPLAY}`, query: { calendarDate: '2026-11-23' } });
    expect(client.requests[1]).toMatchObject({ path: '/weight-service/weight/dateRange', query: { startDate: '2026-11-23', endDate: '2026-11-23' } });
  });

  it('add_weigh_in keeps local wall time and derives GMT in the profile timezone (UTC+14)', async () => {
    const { client, runner } = await fakeRunner();
    client.timeZone.mockResolvedValue('Pacific/Kiritimati');
    await runner.run('add_weigh_in', { params: { weight: 80, timestamp: '2026-06-01T09:30:00' } });
    expect(client.requests[0]).toMatchObject({
      method: 'POST', path: '/weight-service/user-weight',
      body: { date: '2026-06-01', dateTimestamp: '2026-06-01T09:30:00.000', gmtTimestamp: '2026-05-31T19:30:00.000', unitKey: 'kg', sourceType: 'MANUAL', value: 80 },
    });
  });

  it('add_weigh_in defaults to now in the Garmin timezone and accepts pounds', async () => {
    freezeClock('2026-11-22T21:30:15.250Z');
    const { client, runner } = await fakeRunner();
    await runner.run('add_weigh_in', { params: { weight: '160.5', unit: 'lb' } });
    expect(client.requests[0]?.body).toEqual({ date: '2026-11-23', dateTimestamp: '2026-11-23T07:30:15.250', gmtTimestamp: '2026-11-22T21:30:15.250', unitKey: 'lbs', sourceType: 'MANUAL', value: 160.5 });
    await expect(runner.run('add_weigh_in', { params: { weight: 70, unit: 'stone' } })).rejects.toThrow(/unit must be "kg" or "lbs"/);
    await expect(runner.run('add_weigh_in', { params: { weight: -1 } })).rejects.toThrow(/positive/);
  });

  it('resolves skipped and repeated DST wall times like zoneinfo fold=0', async () => {
    const { client, runner } = await fakeRunner();
    client.timeZone.mockResolvedValue('America/New_York');
    await runner.run('add_weigh_in', { params: { weight: 70, date: '2026-03-08', time: '02:30' } });
    await runner.run('add_weigh_in', { params: { weight: 70, date: '2026-11-01', time: '01:30' } });
    await runner.run('add_weigh_in', { params: { weight: 70, date: '2026-07-04' } });
    await runner.run('add_weigh_in', { params: { weight: 70, timestamp: '2026-07-04T08:00:00+02:00' } });
    expect(client.requests.map((request) => [(request.body as { dateTimestamp: string }).dateTimestamp, (request.body as { gmtTimestamp: string }).gmtTimestamp])).toEqual([
      ['2026-03-08T02:30:00.000', '2026-03-08T07:30:00.000'],
      ['2026-11-01T01:30:00.000', '2026-11-01T05:30:00.000'],
      ['2026-07-04T00:00:00.000', '2026-07-04T04:00:00.000'],
      ['2026-07-04T08:00:00.000', '2026-07-04T06:00:00.000'],
    ]);
  });

  it('add_weigh_in_with_timestamps reads a naive GMT value as UTC and derives it otherwise', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('add_weigh_in_with_timestamps', { params: { weight: 70, dateTimestamp: '2026-11-23T07:05:00', gmtTimestamp: '2026-11-22T21:05:00' } });
    await runner.run('add_weigh_in_with_timestamps', { params: { weight: 70, unitKey: 'lbs', dateTimestamp: '2026-11-23T07:05' } });
    expect(client.requests[0]?.body).toEqual({ dateTimestamp: '2026-11-23T07:05:00.000', gmtTimestamp: '2026-11-22T21:05:00.000', unitKey: 'kg', sourceType: 'MANUAL', value: 70 });
    expect(client.requests[1]?.body).toMatchObject({ dateTimestamp: '2026-11-23T07:05:00.000', gmtTimestamp: '2026-11-22T21:05:00.000', unitKey: 'lbs' });
  });

  it('delete_weigh_ins refuses several samples unless deleteAll is true', async () => {
    const day = { dateWeightList: [{ samplePk: 111 }, { samplePk: 222 }] };
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/weight-service/weight/dayview/', () => jsonResponse(day))] });
    await expect(runner.run('delete_weigh_ins', { params: { date: '2026-11-23' } })).rejects.toThrow(/Found 2 weigh-ins on 2026-11-23 \(samplePk 111, 222\)\. Pass deleteAll: true/);
    expect(client.requests.map(line)).toEqual(['GET /weight-service/weight/dayview/2026-11-23']);
    const result = await runner.run('delete_weigh_ins', { params: { date: '2026-11-23', deleteAll: true } });
    expect(result.data).toEqual({ date: '2026-11-23', deleted: 2, samplePks: [111, 222] });
    expect(client.requests.slice(1).map(line)).toEqual(['GET /weight-service/weight/dayview/2026-11-23', 'DELETE /weight-service/weight/2026-11-23/byversion/111', 'DELETE /weight-service/weight/2026-11-23/byversion/222']);
    expect(client.requests[1]?.query).toEqual({ includeAll: true });
  });

  it('delete_weigh_ins deletes a single sample and reports empty days', async () => {
    const days: Record<string, unknown> = { '2026-11-23': { dateWeightList: [{ samplePk: 5 }] }, '2026-11-24': { dateWeightList: [] } };
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/dayview/', (request) => jsonResponse(days[request.path.split('/').pop() ?? '']))] });
    expect((await runner.run('delete_weigh_ins', { params: { cdate: '2026-11-23' } })).data).toMatchObject({ deleted: 1 });
    expect((await runner.run('delete_weigh_ins', { params: { date: '2026-11-24' } })).data).toMatchObject({ deleted: 0, message: 'No weigh-ins found on 2026-11-24' });
    expect(client.requests.filter((request) => request.method === 'DELETE').map(line)).toEqual(['DELETE /weight-service/weight/2026-11-23/byversion/5']);
  });

  it('set_blood_pressure builds local/GMT timestamps, validates ranges and makes pulse optional', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('set_blood_pressure', { params: { systolic: 120, diastolic: 80, pulse: 65, notes: 'rested', date: '2026-11-23', time: '08:00' } });
    expect(client.requests[0]).toMatchObject({
      method: 'POST', path: '/bloodpressure-service/bloodpressure',
      body: { measurementTimestampLocal: '2026-11-23T08:00:00.000', measurementTimestampGMT: '2026-11-22T22:00:00.000', systolic: 120, diastolic: 80, sourceType: 'MANUAL', notes: 'rested', pulse: 65 },
    });
    await runner.run('set_blood_pressure', { params: { systolic: 120, diastolic: 80, timestamp: '2026-11-23T08:00' } });
    expect(client.requests[1]?.body).not.toHaveProperty('pulse');
    expect(client.requests[1]?.body).toMatchObject({ notes: '' });
    await expect(runner.run('set_blood_pressure', { params: { systolic: 120, diastolic: 80, pulse: 300 } })).rejects.toThrow(/pulse must be an integer between 20 and 250/);
    await expect(runner.run('set_blood_pressure', { params: { systolic: 120.5, diastolic: 80 } })).rejects.toThrow(/systolic/);
  });

  it('update_blood_pressure sends the measurement with the new note, looking it up by version when needed', async () => {
    const measurement = { version: 17, systolic: 120, diastolic: 80, notes: 'old', measurementTimestampGMT: '2026-11-22T22:00:00.0' };
    const { client, runner } = await fakeRunner({
      routes: [on('GET', '/bloodpressure-service/bloodpressure/range/', () => jsonResponse({ measurementSummaries: [{ measurements: [{ version: 16 }, measurement] }] }))],
    });
    await runner.run('update_blood_pressure', { body: { measurement, notes: 'new' } });
    expect(client.requests[0]).toMatchObject({ method: 'PUT', path: '/bloodpressure-service/bloodpressure', body: { ...measurement, notes: 'new' } });
    await runner.run('update_blood_pressure', { params: { version: 17, date: '2026-11-23', notes: '' } });
    expect(client.requests.slice(1).map(line)).toEqual(['GET /bloodpressure-service/bloodpressure/range/2026-11-23/2026-11-23', 'PUT /bloodpressure-service/bloodpressure']);
    expect(client.requests[2]?.body).toEqual({ ...measurement, notes: '' });
    await expect(runner.run('update_blood_pressure', { body: { measurement: { systolic: 120 }, notes: 'x' } })).rejects.toThrow(/version/);
    await expect(runner.run('update_blood_pressure', { params: { version: 99, date: '2026-11-23', notes: 'x' } })).rejects.toThrow(/No blood-pressure reading with version 99/);
  });
});

describe('FIT body-composition encoder', () => {
  // Hand-assembled from fit.py: header, then definition + data records for file_id (local 0),
  // file_creator (1), device_info (2) and weight_scale (3); little-endian; None = invalid marker.
  const EXPECTED = hex(`
    0c 10 6c 00 c6 00 00 00 2e 46 49 54
    40 00 00 00 00 06  03 04 8c  04 04 86  01 02 84  02 02 84  05 02 84  00 01 00
    00  00 00 00 00  05 36 66 45  ff ff  ff ff  ff ff  09
    41 00 00 31 00 02  00 02 84  01 01 02
    01  ff ff  ff
    42 00 00 17 00 0c  fd 04 86  03 04 8c  07 04 86  08 04 86  02 02 84  04 02 84  05 02 84  0a 02 84  00 01 02  01 01 02  06 01 02  0b 01 02
    02  d8 12 66 45  00 00 00 00  ff ff ff ff  ff ff ff ff  ff ff  ff ff  ff ff  ff ff  ff  ff  ff  ff
    43 00 00 1e 00 0d  fd 04 86  00 02 84  01 02 84  02 02 84  03 02 84  04 02 84  05 02 84  07 02 84  09 02 84  08 01 02  0a 01 02  0b 01 02  0d 02 84
    03  d8 12 66 45  52 1c  30 07  7c 15  ff ff  36 01  02 0d  c8 19  ff ff  ff  22  ff  dd 00
  `);
  const VALUES = { weight: 72.5, percentFat: 18.4, percentHydration: 55, boneMass: 3.1, muscleMass: 33.3, basalMet: 1650, metabolicAge: 34, bmi: 22.1 };
  const MEASURED = Date.UTC(2026, 10, 22, 21, 30); // FIT 1164317400 = 0x456612d8
  const CREATED = Date.UTC(2026, 10, 23, 0, 0, 5, 700); // FIT 1164326405 = 0x45663605 (fraction truncated)

  it('produces the byte layout of fit.py with a valid trailing CRC', () => {
    const file = encodeBodyCompositionFit(VALUES, MEASURED, CREATED);
    expect(file.length).toBe(212);
    expect(Buffer.from(file.subarray(0, 210)).toString('hex')).toBe(Buffer.from(EXPECTED).toString('hex'));
    const stored = file[210]! | (file[211]! << 8);
    expect(stored).toBe(crc16Arc(file.subarray(0, 210)));
    expect(crc16Arc(file)).toBe(0);
  });

  it('implements the FIT CRC-16 (CRC-16/ARC check value 0xBB3D)', () => {
    expect(fitCrc(new TextEncoder().encode('123456789'))).toBe(0xbb3d);
    expect(fitCrc(new Uint8Array())).toBe(0);
  });

  it('avoids float truncation artefacts and rejects values the format cannot hold', () => {
    // Python's int(18.4 * 100) is 1839; the port stores the intended 1840 (bytes 30 07 above).
    expect(18.4 * 100).toBeLessThan(1840);
    expect(() => encodeBodyCompositionFit({ weight: 700 }, MEASURED, CREATED)).toThrow(/weight is outside the range/);
    expect(() => encodeBodyCompositionFit({ weight: 70, metabolicAge: 255 }, MEASURED, CREATED)).toThrow(/metabolicAge/);
  });

  it('add_body_composition uploads body_composition.fit as multipart', async () => {
    freezeClock('2026-11-23T00:00:05.700Z');
    const { client, runner } = await fakeRunner({ routes: [on('POST', '/upload-service/upload', () => jsonResponse({ detailedImportResult: { uploadId: 1 } }))] });
    const result = await runner.run('add_body_composition', { params: { ...VALUES, date: '2026-11-23', time: '07:30' } });
    expect(result.data).toEqual({ detailedImportResult: { uploadId: 1 } });
    const request = client.requests[0];
    expect(line(request!)).toBe('POST /upload-service/upload');
    expect(request?.body).toBeUndefined();
    const file = request?.formData?.get('file') as File;
    expect(file.name).toBe('body_composition.fit');
    const bytes = new Uint8Array(await file.arrayBuffer());
    expect(Buffer.from(bytes.subarray(0, 210)).toString('hex')).toBe(Buffer.from(EXPECTED).toString('hex'));
  });

  it('add_body_composition converts pounds for every mass field', async () => {
    freezeClock('2026-11-23T00:00:05.700Z');
    const { client, runner } = await fakeRunner();
    await runner.run('add_body_composition', { params: { weight: 160, unit: 'lbs', boneMass: 6.6, percentFat: 20, timestamp: '2026-11-23T07:30:00' } });
    const bytes = new Uint8Array(await (client.requests[0]?.formData?.get('file') as File).arrayBuffer());
    expect(Buffer.from(bytes).equals(Buffer.from(encodeBodyCompositionFit({ weight: 160 * 0.45359237, boneMass: 6.6 * 0.45359237, percentFat: 20 }, MEASURED, CREATED)))).toBe(true);
    await expect(runner.run('add_body_composition', { params: { weight: 70, percentFat: -1 } })).rejects.toThrow(/cannot be negative/);
  });
});

describe('metrics', () => {
  it('get_lactate_threshold latest mode merges the threshold entries with running power', async () => {
    const { client, runner } = await fakeRunner({
      routes: [
        on('GET', '/powerToWeight/latest/', () => jsonResponse([{ functionalThresholdPower: 250, weight: 70 }])),
        on('GET', '/latestLactateThreshold', () => jsonResponse([
          { userProfilePK: 1, version: 3, calendarDate: '2026-11-01', sequence: 2, speed: 3.6, heartRate: null },
          { userProfilePK: 1, version: 4, calendarDate: '2026-11-02', sequence: 3, speed: null, hearRate: 168 },
        ])),
      ],
    });
    expect((await runner.run('get_lactate_threshold')).data).toEqual({
      speed_and_heart_rate: { userProfilePK: 1, version: 3, calendarDate: '2026-11-01', sequence: 2, speed: 3.6, heartRate: 168, heartRateCycling: null },
      power: { functionalThresholdPower: 250, weight: 70 },
    });
    expect(client.requests[0]).toMatchObject({ path: '/biometric-service/biometric/powerToWeight/latest/2026-11-23', query: { sport: 'Running' } });
    expect(client.requests[1]?.path).toBe('/biometric-service/biometric/latestLactateThreshold');
  });

  it('get_lactate_threshold range mode calls power, speed and heart-rate series', async () => {
    const { client, runner } = await fakeRunner({ routes: [(request) => jsonResponse({ series: request.path.split('/')[3] })] });
    const result = await runner.run('get_lactate_threshold', { params: { startDate: '2026-06-01', endDate: '2026-11-30', aggregation: 'weekly' } });
    expect(client.requests.map(line)).toEqual([
      'GET /biometric-service/stats/functionalThresholdPower/range/2026-06-01/2026-11-30',
      'GET /biometric-service/stats/lactateThresholdSpeed/range/2026-06-01/2026-11-30',
      'GET /biometric-service/stats/lactateThresholdHeartRate/range/2026-06-01/2026-11-30',
    ]);
    expect(client.requests[1]?.query).toEqual({ sport: 'RUNNING', aggregation: 'weekly', aggregationStrategy: 'LATEST' });
    expect(result.data).toEqual({ speed: { series: 'lactateThresholdSpeed' }, heart_rate: { series: 'lactateThresholdHeartRate' }, power: { series: 'functionalThresholdPower' } });
  });

  it('get_lactate_threshold range defaults the end to today and rejects inverted ranges before any request', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('get_lactate_threshold', { params: { latest: false, startDate: '2026-11-01' } });
    expect(client.requests[0]?.path).toBe('/biometric-service/stats/functionalThresholdPower/range/2026-11-01/2026-11-23');
    await expect(runner.run('get_lactate_threshold', { params: { startDate: '2026-11-30', endDate: '2026-11-01' } })).rejects.toThrow(/start date cannot be after end date/);
    await expect(runner.run('get_lactate_threshold', { params: { latest: false } })).rejects.toThrow(/startDate is required/);
    expect(client.requests).toHaveLength(3);
  });

  it('get_morning_training_readiness prefers AFTER_WAKEUP_RESET and falls back to the first entry', async () => {
    const answers = [
      [{ inputContext: 'UPDATE_REALTIME', score: 40 }, { inputContext: 'AFTER_WAKEUP_RESET', score: 70 }],
      [{ inputContext: null, score: 55 }, { inputContext: null, score: 60 }],
      [],
    ];
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse(answers.shift())] });
    expect((await runner.run('get_morning_training_readiness')).data).toEqual({ inputContext: 'AFTER_WAKEUP_RESET', score: 70 });
    expect((await runner.run('get_morning_training_readiness', { params: { date: '2026-11-20' } })).data).toEqual({ inputContext: null, score: 55 });
    expect((await runner.run('get_morning_training_readiness')).data).toBeNull();
    expect(client.requests.map((request) => request.path)).toEqual([
      '/metrics-service/metrics/trainingreadiness/2026-11-23',
      '/metrics-service/metrics/trainingreadiness/2026-11-20',
      '/metrics-service/metrics/trainingreadiness/2026-11-23',
    ]);
  });

  it('get_race_predictions dispatches latest versus range', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('get_race_predictions');
    await runner.run('get_race_predictions', { params: { startDate: '2026-01-01', endDate: '2026-11-30', type: 'monthly' } });
    await runner.run('get_race_predictions', { params: { startDate: '2026-11-01', endDate: '2026-11-30' } });
    expect(client.requests[0]?.path).toBe(`/metrics-service/metrics/racepredictions/latest/${DISPLAY}`);
    expect(client.requests[1]).toMatchObject({ path: `/metrics-service/metrics/racepredictions/monthly/${DISPLAY}`, query: { fromCalendarDate: '2026-01-01', toCalendarDate: '2026-11-30' } });
    expect(client.requests[2]?.path).toBe(`/metrics-service/metrics/racepredictions/daily/${DISPLAY}`);
    await expect(runner.run('get_race_predictions', { params: { startDate: '2025-01-01', endDate: '2026-11-30' } })).rejects.toThrow(/more than one year/);
    await expect(runner.run('get_race_predictions', { params: { type: 'daily' } })).rejects.toThrow(/both startDate and endDate/);
    await expect(runner.run('get_race_predictions', { params: { startDate: '2026-11-01', endDate: '2026-11-30', type: 'weekly' } })).rejects.toThrow(/type must be one of daily, monthly/);
  });
});

describe('health ranges and shaping', () => {
  it('get_daily_steps uses one request up to 28 days and passes the response through', async () => {
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse({ raw: true })] });
    expect((await runner.run('get_daily_steps', { params: { start: '2026-01-01', end: '2026-01-28' } })).data).toEqual({ raw: true });
    expect(client.requests.map((request) => request.path)).toEqual(['/usersummary-service/stats/steps/daily/2026-01-01/2026-01-28']);
  });

  it('get_daily_steps splits longer ranges into 28-day chunks and concatenates them', async () => {
    const { client, runner } = await fakeRunner({ routes: [(request) => jsonResponse([{ chunk: request.path.slice(-21) }])] });
    const result = await runner.run('get_daily_steps', { params: { startDate: '2026-01-01', endDate: '2026-01-30' } });
    expect(client.requests.map((request) => request.path)).toEqual([
      '/usersummary-service/stats/steps/daily/2026-01-01/2026-01-28',
      '/usersummary-service/stats/steps/daily/2026-01-29/2026-01-30',
    ]);
    expect(result.data).toEqual([{ chunk: '2026-01-01/2026-01-28' }, { chunk: '2026-01-29/2026-01-30' }]);
    await expect(runner.run('get_daily_steps', { params: { start: '2026-02-01', end: '2026-01-01' } })).rejects.toThrow(/start date cannot be after end date/);
  });

  it('get_sleep_daily chunks at 28-day boundaries, de-duplicates by calendarDate and sorts', async () => {
    const { client, runner } = await fakeRunner({
      routes: [() => jsonResponse({ individualStats: [{ calendarDate: '2026-02-26', score: 2 }, { calendarDate: '2026-01-01', score: 1 }, { calendarDate: '2026-01-01', score: 9 }, { score: 0 }] })],
    });
    const result = await runner.run('get_sleep_daily', { params: { start: '2026-01-01', end: '2026-02-26' } });
    expect(client.requests.map((request) => request.path)).toEqual([
      '/sleep-service/stats/sleep/daily/2026-01-01/2026-01-28',
      '/sleep-service/stats/sleep/daily/2026-01-29/2026-02-25',
      '/sleep-service/stats/sleep/daily/2026-02-26/2026-02-26',
    ]);
    expect(result.data).toEqual([{ calendarDate: '2026-01-01', score: 1 }, { calendarDate: '2026-02-26', score: 2 }]);
  });

  it('get_rhr_daily flattens metricsMap and drops null values', async () => {
    const payload = { allMetrics: { metricsMap: { WELLNESS_RESTING_HEART_RATE: [{ calendarDate: '2026-03-01', value: 52 }, { calendarDate: '2026-03-02', value: null }] } } };
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse(payload)] });
    expect((await runner.run('get_rhr_daily', { params: { start: '2026-03-01', end: '2026-03-02' } })).data).toEqual([{ calendarDate: '2026-03-01', value: 52 }]);
    expect(client.requests[0]).toMatchObject({ path: `/userstats-service/wellness/daily/${DISPLAY}`, query: { fromDate: '2026-03-01', untilDate: '2026-03-02', metricId: 60 } });
  });

  it('get_calories_daily merges active and BMR calories by date', async () => {
    const payload = {
      allMetrics: {
        metricsMap: {
          WELLNESS_ACTIVE_CALORIES: [{ calendarDate: '2026-03-01', value: 400 }],
          WELLNESS_BMR_CALORIES: [{ calendarDate: '2026-03-02', value: 1500 }, { calendarDate: '2026-03-01', value: 1600 }],
        },
      },
    };
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse(payload)] });
    expect((await runner.run('get_calories_daily', { params: { start: '2026-03-01', end: '2026-03-02' } })).data).toEqual([
      { calendarDate: '2026-03-01', active: 400, resting: 1600, total: 2000 },
      { calendarDate: '2026-03-02', active: null, resting: 1500, total: 1500 },
    ]);
    expect(client.requests[0]?.query).toEqual({ fromDate: '2026-03-01', untilDate: '2026-03-02', metricId: [22, 23] });
  });

  it('get_spo2_data converts a string seven-day average to a number', async () => {
    const answers = [{ lastSevenDaysAvgSpO2: '94.42857142857143', averageSpO2: 95 }, { lastSevenDaysAvgSpO2: 93 }];
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse(answers.shift())] });
    expect((await runner.run('get_spo2_data', { params: { date: '2026-03-15' } })).data).toEqual({ lastSevenDaysAvgSpO2: 94.42857142857143, averageSpO2: 95 });
    expect((await runner.run('get_spo2_data')).data).toEqual({ lastSevenDaysAvgSpO2: 93 });
    expect(client.requests.map((request) => request.path)).toEqual(['/wellness-service/wellness/daily/spo2/2026-03-15', '/wellness-service/wellness/daily/spo2/2026-11-23']);
  });

  it('add_hydration_data defaults to now and includes the profile id', async () => {
    freezeClock('2026-11-23T04:05:06.789Z');
    const { client, runner } = await fakeRunner();
    await runner.run('add_hydration_data', { params: { amount: 500 } });
    expect(client.requests[0]).toEqual({
      method: 'PUT', path: '/usersummary-service/usersummary/hydration/log', query: {},
      body: { calendarDate: '2026-11-23', timestampLocal: '2026-11-23T14:05:06.789', valueInML: 500, userProfileId: 42 },
    });
  });

  it('add_hydration_data converts units and follows the Python date/timestamp rules', async () => {
    const { client, runner } = await fakeRunner();
    client.profile.mockRejectedValue(new Error('offline'));
    await runner.run('add_hydration_data', { params: { amount: 8, unit: 'oz', date: '2026-11-20' } });
    await runner.run('add_hydration_data', { params: { valueInML: -250, timestamp: '2026-11-20T18:30:00+05:00' } });
    await runner.run('add_hydration_data', { params: { amount: 1.5, unit: 'l', date: '2026-11-20', time: '09:15' } });
    expect(client.requests.map((request) => request.body)).toEqual([
      { calendarDate: '2026-11-20', timestampLocal: '2026-11-20T00:00:00.000', valueInML: 236.5882365 },
      { calendarDate: '2026-11-20', timestampLocal: '2026-11-20T18:30:00.000', valueInML: -250 },
      { calendarDate: '2026-11-20', timestampLocal: '2026-11-20T09:15:00.000', valueInML: 1500 },
    ]);
    await expect(runner.run('add_hydration_data', { params: { amount: 11, unit: 'l' } })).rejects.toThrow(/unreasonably high/);
    await expect(runner.run('add_hydration_data', { params: { amount: 100, date: '2026-11-21', timestamp: '2026-11-20T10:00:00' } })).rejects.toThrow(/doesn't match date/);
    await expect(runner.run('add_hydration_data', { params: { amount: 100, unit: 'gallon' } })).rejects.toThrow(/unit must be ml, l, oz or cup/);
  });

  it('add_jetlag_trip validates flights and adds the profile id as userId', async () => {
    const flight = { originLocation: 'Portland, OR', originTimezone: '-07:00', originTimestamp: '2026-10-04T15:20:00.00', destinationLocation: 'Melbourne', destinationTimezone: '+11:00', destinationTimestamp: '2026-10-06T06:45:00.00' };
    const { client, runner } = await fakeRunner();
    await runner.run('add_jetlag_trip', { body: { startDate: '2026-10-04', endDate: '2026-10-09', flights: [flight] } });
    expect(client.requests[0]).toMatchObject({ method: 'POST', path: '/jetlag-service/jetlag/trip', body: { startDate: '2026-10-04', endDate: '2026-10-09', flights: [flight], userId: 42 } });
    const invalid: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...flight, originLocation: '' }, /flights\[0\] is missing originLocation/],
      [{ ...flight, destinationTimezone: 'Australia/Melbourne' }, /destinationTimezone must be a UTC offset/],
      [{ ...flight, originTimezone: '+14:30' }, /originTimezone must be a UTC offset/],
      [{ ...flight, destinationTimestamp: '2026-10-06' }, /invalid flights\[0\]\.destinationTimestamp: must hold a date/],
      [{ ...flight, originTimestamp: '2026-10-04T25:00:00' }, /invalid flights\[0\]\.originTimestamp/],
      [{ ...flight, originTimestamp: '2026-10-04T15:20:00-07:00' }, /local time without an offset/],
    ];
    for (const [bad, message] of invalid) {
      await expect(runner.run('add_jetlag_trip', { body: { startDate: '2026-10-04', endDate: '2026-10-09', flights: [bad] } })).rejects.toThrow(message);
    }
    await expect(runner.run('add_jetlag_trip', { body: { startDate: '2026-10-09', endDate: '2026-10-04', flights: [flight] } })).rejects.toThrow(/start date cannot be after/);
    expect(client.requests).toHaveLength(1);
  });

  it('update_jetlag_trip puts tripId on the trip and every flight', async () => {
    const flight = { flightId: 5, tripId: 999, originLocation: 'A', originTimezone: '-07:00', originTimestamp: '2026-10-04T15:20:00', destinationLocation: 'B', destinationTimezone: '+11:00', destinationTimestamp: '2026-10-06T06:45:00' };
    const { client, runner } = await fakeRunner();
    await runner.run('update_jetlag_trip', { body: { tripId: '7', startDate: '2026-10-04', endDate: '2026-10-12', flights: [flight] } });
    expect(client.requests[0]).toMatchObject({ method: 'PUT', path: '/jetlag-service/jetlag/trip', body: { tripId: 7, endDate: '2026-10-12', userId: 42, flights: [{ ...flight, tripId: 7 }] } });
    expect(flight.tripId).toBe(999);
  });
});

describe('devices', () => {
  it('get_device_solar_data uses a single-day view when endDate is omitted', async () => {
    const { client, runner } = await fakeRunner({ routes: [() => jsonResponse({ deviceSolarInput: { solarDailyDataDTOs: [] } })] });
    expect((await runner.run('get_device_solar_data', { params: { deviceId: 3, date: '2026-11-20' } })).data).toEqual({ solarDailyDataDTOs: [] });
    await runner.run('get_device_solar_data', { params: { deviceId: 3, startDate: '2026-11-20', endDate: '2026-11-23' } });
    expect(client.requests[0]).toMatchObject({ path: '/web-gateway/solar/3/2026-11-20/2026-11-20', query: { singleDayView: true } });
    expect(client.requests[1]).toMatchObject({ path: '/web-gateway/solar/3/2026-11-20/2026-11-23', query: { singleDayView: false } });
    const missing = await fakeRunner({ routes: [() => jsonResponse({})] });
    await expect(missing.runner.run('get_device_solar_data', { params: { deviceId: 3, startDate: '2026-11-20' } })).rejects.toThrow(/no solar input/);
  });

  it('get_device_alarms concatenates alarms from every device', async () => {
    const { client, runner } = await fakeRunner({
      routes: [
        on('GET', '/device-service/deviceregistration/devices', () => jsonResponse([{ deviceId: 1 }, { deviceId: 2 }, { displayName: 'no id' }])),
        on('GET', '/device-info/settings/1', () => jsonResponse({ alarms: [{ alarmId: 'a' }] })),
        on('GET', '/device-info/settings/2', () => jsonResponse({ alarms: [{ alarmId: 'b' }, { alarmId: 'c' }] })),
      ],
    });
    expect((await runner.run('get_device_alarms')).data).toEqual([{ alarmId: 'a' }, { alarmId: 'b' }, { alarmId: 'c' }]);
    expect(client.requests.map(line)).toEqual([
      'GET /device-service/deviceregistration/devices',
      'GET /device-service/deviceservice/device-info/settings/1',
      'GET /device-service/deviceservice/device-info/settings/2',
    ]);
  });

  it('push_workout_to_device posts the Python device message with explicit IDs', async () => {
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/workout-service/workout/123', () => jsonResponse({ workoutName: 'Easy Run' }))] });
    await runner.run('push_workout_to_device', { params: { workoutId: 123, deviceId: '456' } });
    expect(client.requests.map(line)).toEqual(['GET /workout-service/workout/123', 'POST /device-service/devicemessage/messages']);
    expect(client.requests[1]?.body).toEqual([{ deviceId: 456, messageUrl: 'workout-service/workout/FIT/123', messageType: 'workouts', groupName: null, messageName: 'Easy Run', priority: 1, fileType: 'FIT', metaDataId: 123 }]);
  });

  it('push_workout_to_device defaults to the last-used device and the first library workout', async () => {
    const { client, runner } = await fakeRunner({
      routes: [
        on('GET', '/mylastused', () => jsonResponse({ userDeviceId: 789 })),
        on('GET', '/workout-service/workouts', () => jsonResponse([{ workoutId: 555 }])),
        on('GET', '/workout-service/workout/555', () => jsonResponse({ workoutName: 'Last' })),
      ],
    });
    await runner.run('push_workout_to_device');
    expect(client.requests.map(line)).toEqual(['GET /device-service/deviceservice/mylastused', 'GET /workout-service/workouts', 'GET /workout-service/workout/555', 'POST /device-service/devicemessage/messages']);
    expect(client.requests[1]?.query).toEqual({ start: 0, limit: 1 });
    expect(client.requests[3]?.body).toMatchObject([{ deviceId: 789, metaDataId: 555, messageName: 'Last' }]);
  });

  it('push_workout_to_device refuses when the library is empty', async () => {
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/workout-service/workouts', () => jsonResponse([]))] });
    await expect(runner.run('push_workout_to_device', { params: { deviceId: 456 } })).rejects.toThrow(/No workouts found/);
    expect(client.requests.some((request) => request.method === 'POST')).toBe(false);
    await expect(runner.run('push_workout_to_device', { params: { workoutId: 0, deviceId: 456 } })).rejects.toThrow(/positive integer/);
  });

  it('set_primary_training_device sends an integer deviceId', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('set_primary_training_device', { params: { deviceId: '123' } });
    expect(client.requests[0]).toMatchObject({ method: 'PUT', path: '/userprofile-service/userprofile/user-settings/primary-training-device', body: { deviceId: 123 } });
  });

  it('request_reload appends the optional device ID', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('request_reload', { params: { date: '2026-11-20' } });
    await runner.run('request_reload', { params: { date: '2026-11-20', deviceId: 3456 } });
    expect(client.requests.map(line)).toEqual(['POST /wellness-service/wellness/epoch/request/2026-11-20', 'POST /wellness-service/wellness/epoch/request/2026-11-20/3456']);
    expect(client.requests[1]?.body).toBeUndefined();
  });
});

describe('gear', () => {
  it('create_gear matches the captured "Add Gear" payload', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('create_gear', { body: { gearType: 'shoes', brand: 'Anta', model: 'A-Flash', name: 'Test', firstUseDate: '2026-09-06', usageType: 'distance', maxUsageDistanceKm: 650, notes: 'My notes', activityTypeKeys: ['running'] } });
    expect(client.requests[0]).toEqual({
      method: 'POST', path: '/gear-service/gear/v2', query: {},
      body: {
        uuid: null, gearType: 'SHOES', brand: 'Anta', model: 'A-Flash', name: 'Test', firstUseDate: '2026-09-06', maxUsageDate: null,
        maxUsageDistanceMeters: 650000, maxUsageDurationSeconds: 0, usageType: 'DISTANCE', notes: 'My notes',
        associatedActivityTypes: [{ activityTypeKey: 'running', defaultGear: true, preferredGear: false }],
      },
    });
  });

  it('create_gear defaults and rounds thresholds like Python round()', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('create_gear', { body: { gearType: 'BIKE', brand: 'Trek', model: 'Domane', name: 'Road', maxUsageDistanceKm: 0.0025, maxUsageDurationMinutes: 1.5 } });
    expect(client.requests[0]?.body).toMatchObject({ firstUseDate: '2026-11-23', usageType: 'DISTANCE', notes: '', maxUsageDistanceMeters: 2, maxUsageDurationSeconds: 90, associatedActivityTypes: [] });
    await expect(runner.run('create_gear', { body: { gearType: 'SHOES', brand: 'A', model: 'B', name: 'C', maxUsageDistanceKm: 0.0001 } })).rejects.toThrow(/maxUsageDistanceKm must be at least 0\.001/);
    await expect(runner.run('create_gear', { body: { gearType: 'SHOES', brand: '', model: 'B', name: 'C' } })).rejects.toThrow(/brand must be a non-empty string/);
    await expect(runner.run('create_gear', { body: { gearType: 'SHOES', brand: 'A', model: 'B', name: 'C', maxUsageDurationMinutes: 0.001 } })).rejects.toThrow(/maxUsageDurationMinutes/);
  });

  it('update_gear sends the complete object with changes and re-reads it', async () => {
    const uuid = '3c814e7a-0db1-41a4-bdb8-4944db6fb8b3';
    const gear = { uuid, name: 'Trail shoes', numActivitiesLinked: 0, notes: 'old', maxUsageDistanceMeters: 500000, maxUsageDurationSeconds: 3600, associatedActivityTypes: [{ activityTypeKey: 'running' }] };
    const { client, runner } = await fakeRunner({ routes: [on('GET', `/gear-service/gear/v2/${uuid}`, () => jsonResponse(gear))] });
    const result = await runner.run('update_gear', { params: { gearUuid: uuid, notes: 'New note', maxUsageDistanceKm: 700, maxUsageDurationMinutes: 0 } });
    expect(client.requests.map(line)).toEqual([`GET /gear-service/gear/v2/${uuid}`, `PUT /gear-service/gear/v2/${uuid}`, `GET /gear-service/gear/v2/${uuid}`]);
    expect(client.requests[1]?.body).toEqual({ ...gear, notes: 'New note', maxUsageDistanceMeters: 700000, maxUsageDurationSeconds: 0 });
    expect(result.data).toEqual(gear);
    await expect(runner.run('update_gear', { params: { gearUuid: uuid, name: '   ' } })).rejects.toThrow(/name must be a non-empty string/);
    await expect(runner.run('update_gear', { params: { gearUuid: 'not-a-uuid', notes: 'x' } })).rejects.toThrow(/gear UUID/);
  });

  it('set_gear_default dispatches PUT or DELETE and explains a 404', async () => {
    const uuid = '3c814e7a0db141a4bdb84944db6fb8b3';
    const { client, runner } = await fakeRunner({ routes: [on('DELETE', '/activityType/CYCLING', () => ({ status: 404, contentType: 'application/json', buffer: Buffer.from('{}') }))] });
    client.request.mockImplementationOnce(async (request) => { client.requests.push(request); return emptyResponse(); });
    await runner.run('set_gear_default', { params: { gearUuid: uuid, activityType: 'running' } });
    expect(line(client.requests[0]!)).toBe(`PUT /gear-service/gear/${uuid}/activityType/RUNNING/default/true`);
    await runner.run('set_gear_default', { params: { gearUuid: uuid, activityType: 'running', defaultGear: false } });
    expect(line(client.requests[1]!)).toBe(`DELETE /gear-service/gear/${uuid}/activityType/RUNNING`);
    client.request.mockImplementationOnce(async (request) => { client.requests.push(request); throw new GarminApiError('Garmin could not find this item', 404, 'not_found'); });
    await expect(runner.run('set_gear_default', { params: { gearUuid: uuid, activityType: 'cycling', defaultGear: false } })).rejects.toThrow(/gear not found .*update_gear/);
    await expect(runner.run('set_gear_default', { params: { gearUuid: uuid, activityType: 'run!' } })).rejects.toThrow(/letters and underscores/);
  });

  it('set_gear_status upper-cases and validates the status', async () => {
    const uuid = '3c814e7a-0db1-41a4-bdb8-4944db6fb8b3';
    const { client, runner } = await fakeRunner();
    await runner.run('set_gear_status', { params: { gearUuid: uuid, status: 'retired' } });
    expect(line(client.requests[0]!)).toBe(`PUT /gear-service/gear/v2/${uuid}/status/RETIRED`);
    await expect(runner.run('set_gear_status', { params: { gearUuid: uuid, status: 'lost' } })).rejects.toThrow(/ACTIVE, RETIRED/);
  });
});

describe('workouts and calendar', () => {
  it('get_next_scheduled_workout reads this and next month (0-based) and returns the earliest upcoming workout', async () => {
    const months: Record<string, unknown> = {
      '/calendar-service/year/2026/month/11': { calendarItems: [{ itemType: 'workout', date: '2026-12-14', title: 'past' }, { itemType: 'note', date: '2026-12-16' }, { itemType: 'workout', date: '2026-12-20', title: 'later' }] },
      '/calendar-service/year/2027/month/0': { calendarItems: [{ itemType: 'workout', date: '2027-01-02', title: 'next year' }, { itemType: 'workout', date: '2026-12-15', title: 'today' }] },
    };
    const { client, runner } = await fakeRunner({ today: '2026-12-15', routes: [(request) => jsonResponse(months[request.path] ?? {})] });
    expect((await runner.run('get_next_scheduled_workout')).data).toEqual({ itemType: 'workout', date: '2026-12-15', title: 'today' });
    expect(client.requests.map((request) => request.path)).toEqual(['/calendar-service/year/2026/month/11', '/calendar-service/year/2027/month/0']);
    const empty = await fakeRunner({ routes: [() => jsonResponse({ calendarItems: [] })] });
    expect((await empty.runner.run('get_next_scheduled_workout')).data).toEqual({});
  });

  it('update_workout forces workoutId and accepts a JSON string', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('update_workout', { params: { workoutId: 123 }, body: { workoutId: 999, workoutName: 'Edited' } });
    await runner.run('update_workout', { params: { workoutId: 123 }, body: JSON.stringify({ workoutName: 'From text' }) });
    expect(client.requests.map((request) => [line(request), request.body])).toEqual([
      ['PUT /workout-service/workout/123', { workoutId: 123, workoutName: 'Edited' }],
      ['PUT /workout-service/workout/123', { workoutName: 'From text', workoutId: 123 }],
    ]);
    await expect(runner.run('update_workout', { params: { workoutId: 123 }, body: '{not json' })).rejects.toThrow(/not valid JSON/);
  });

  it('upload_running_workout fills the typed-model defaults and drops nulls', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('upload_running_workout', {
      body: {
        workoutName: 'Easy Run', estimatedDurationInSecs: 1800, description: null,
        workoutSegments: [{ segmentOrder: 1, workoutSteps: [
          { stepOrder: 1, stepType: { stepTypeId: 1, stepTypeKey: 'warmup' }, endConditionValue: 300, targetValueOne: null },
          { stepOrder: 2, numberOfIterations: 3, workoutSteps: [{ stepOrder: 3, stepType: { stepTypeId: 3, stepTypeKey: 'interval' } }] },
        ] }],
      },
    });
    expect(client.requests[0]).toMatchObject({ method: 'POST', path: '/workout-service/workout' });
    expect(client.requests[0]?.body).toEqual({
      workoutName: 'Easy Run', estimatedDurationInSecs: 1800, author: {},
      sportType: { sportTypeId: 1, sportTypeKey: 'running', displayOrder: 1 },
      workoutSegments: [{
        segmentOrder: 1, sportType: { sportTypeId: 1, sportTypeKey: 'running', displayOrder: 1 },
        workoutSteps: [
          { type: 'ExecutableStepDTO', stepOrder: 1, stepType: { stepTypeId: 1, stepTypeKey: 'warmup' }, endConditionValue: 300 },
          { type: 'RepeatGroupDTO', smartRepeat: false, stepOrder: 2, numberOfIterations: 3, workoutSteps: [{ type: 'ExecutableStepDTO', stepOrder: 3, stepType: { stepTypeId: 3, stepTypeKey: 'interval' } }] },
        ],
      }],
    });
    await expect(runner.run('upload_strength_workout', { body: { workoutName: 'x', workoutSegments: [] } })).rejects.toThrow(/workoutSegments must be a non-empty list/);
  });

  it.each([
    ['upload_cycling_workout', { sportTypeId: 2, sportTypeKey: 'cycling', displayOrder: 2 }],
    ['upload_swimming_workout', { sportTypeId: 4, sportTypeKey: 'swimming', displayOrder: 3 }],
    ['upload_strength_workout', { sportTypeId: 5, sportTypeKey: 'strength_training', displayOrder: 5 }],
  ])('%s defaults the typed-model sport type', async (id, sportType) => {
    const { client, runner } = await fakeRunner();
    const workout = { workoutName: 'W', estimatedDurationInSecs: 0, workoutSegments: [{ segmentOrder: 1, workoutSteps: [{ stepOrder: 1 }] }] };
    await runner.run(id, { body: { workout } });
    expect(client.requests[0]).toMatchObject({ method: 'POST', path: '/workout-service/workout', body: { sportType, workoutSegments: [{ sportType }] } });
    await expect(runner.run(id, { body: { workoutName: 'W', workoutSegments: workout.workoutSegments } })).rejects.toThrow(/estimatedDurationInSecs is required/);
  });

  it('schedule_workout and copy_workout shape their bodies', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('schedule_workout', { params: { workoutId: 12, date: '2026-11-28' } });
    await runner.run('copy_workout', { params: { workoutId: 12, name: '  Hill reps (copy)  ' } });
    await runner.run('copy_workout', { params: { workoutId: 12 }, body: 'Plain text name' });
    expect(client.requests[0]).toMatchObject({ method: 'POST', path: '/workout-service/schedule/12', body: { date: '2026-11-28' } });
    expect(client.requests[1]).toMatchObject({ method: 'POST', path: '/workout-service/workout/copy/12', rawBody: 'Hill reps (copy)', headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    expect(client.requests[2]?.rawBody).toBe('Plain text name');
    await expect(runner.run('copy_workout', { params: { workoutId: 12, name: '  ' } })).rejects.toThrow(/non-empty/);
  });

  it('reschedule_workout reads the entry once, reduces the workout and PUTs the new date', async () => {
    const entry = { scheduledWorkoutId: 9, calendarDate: '2026-11-20', workout: { workoutId: 77, workoutName: 'Tempo', steps: [] }, ownerId: 1 };
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/workout-service/schedule/9', () => jsonResponse(entry))] });
    await runner.run('reschedule_workout', { params: { scheduledWorkoutId: 9, date: '2026-11-22' } });
    expect(client.requests.map(line)).toEqual(['GET /workout-service/schedule/9', 'PUT /workout-service/schedule/9']);
    expect(client.requests[1]?.body).toEqual({ scheduledWorkoutId: 9, calendarDate: '2026-11-22', workout: { workoutId: 77 }, ownerId: 1 });
  });

  it('move_calendar_item and calendar notes build the Python bodies', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('move_calendar_item', { params: { itemType: 'workout', itemId: 3, date: '2026-11-29' }, body: { item: { id: 3, title: 'Run', date: '2026-11-28' } } });
    await runner.run('create_calendar_note', { params: { date: '2026-10-20', name: 'Race day', content: 'Easy jog in the morning' } });
    await runner.run('update_calendar_note', { params: { noteId: '55', date: '2026-10-21', title: 'Race day' } });
    expect(client.requests.map((request) => [line(request), request.body])).toEqual([
      ['PUT /calendar-service/calendarItem/workout/3/date/2026-11-29', { id: 3, title: 'Run', date: '2026-11-29' }],
      ['POST /calendar-service/note', { noteName: 'Race day', content: 'Easy jog in the morning', date: '2026-10-20' }],
      ['PUT /calendar-service/note/55', { id: 55, noteName: 'Race day', content: '', date: '2026-10-21' }],
    ]);
    await expect(runner.run('create_calendar_note', { params: { date: '2026-10-20', name: '' } })).rejects.toThrow(/non-empty/);
    await expect(runner.run('move_calendar_item', { params: { itemType: 'work/out', itemId: 3, date: '2026-11-29' } })).rejects.toThrow(/item type key/);
  });

  it('set_course_favorite posts or deletes', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('set_course_favorite', { params: { courseId: 555 } });
    await runner.run('set_course_favorite', { params: { courseId: 555, favorite: 'false' } });
    expect(client.requests.map((request) => [line(request), request.body])).toEqual([
      ['POST /course-service/course/favorites', { courseId: 555 }],
      ['DELETE /course-service/course/favorites/course/555', undefined],
    ]);
  });
});

describe('profile settings and women\'s health', () => {
  it('update_user_settings merges every nested object one level deep', async () => {
    const current = { id: 1, userData: { measurementSystem: 'statute_us', handedness: 'RIGHT' }, userSleep: { sleepTime: 80000, wakeTime: 20000 } };
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/userprofile-service/userprofile/user-settings', () => jsonResponse(current)), on('PUT', '/user-settings', () => emptyResponse())] });
    await runner.run('update_user_settings', { body: { userData: { measurementSystem: 'metric' }, userSleep: { wakeTime: 21600 } } });
    expect(client.requests.map(line)).toEqual(['GET /userprofile-service/userprofile/user-settings', 'PUT /userprofile-service/userprofile/user-settings']);
    expect(client.requests[1]?.body).toEqual({ id: 1, userData: { measurementSystem: 'metric', handedness: 'RIGHT' }, userSleep: { sleepTime: 80000, wakeTime: 21600 } });
  });

  it('update_menstrual_settings merges with the stored settings and reuses the profile id', async () => {
    const profile = { id: 99, userMenstrualCycleSettings: { menstrualCycleType: 'REGULAR', flowTracking: true, physicalSymptomsTracking: true } };
    const { client, runner } = await fakeRunner({ routes: [on('GET', '/user-settings', () => jsonResponse(profile))] });
    await runner.run('update_menstrual_settings', { body: { flowTracking: false } });
    expect(client.requests[1]).toMatchObject({ method: 'PUT', path: '/userprofile-service/userprofile/user-settings' });
    expect(client.requests[1]?.body).toEqual({ userMenstrualCycleSettings: { menstrualCycleType: 'REGULAR', flowTracking: false, physicalSymptomsTracking: true }, id: 99 });
    await runner.run('update_menstrual_settings', { body: { settings: { moodTracking: true }, userSettingsId: 11 } });
    expect(client.requests[3]?.body).toMatchObject({ id: 11, userMenstrualCycleSettings: { moodTracking: true, flowTracking: true } });
  });

  it('update_menstrual_daily_log posts a cleaned, validated snapshot', async () => {
    freezeClock('2026-09-16T12:00:00Z');
    const { client, runner } = await fakeRunner();
    await runner.run('update_menstrual_daily_log', { body: { date: '2026-09-01', symptoms: ['cramps', 'FATIGUE', 'cramps'], moods: ['FINE'], flow: 'medium', discharge: ['CREAMY'], sexDrive: 'low', sexualActivity: 'protected', notes: 'hello', ovulationDay: true } });
    expect(client.requests[0]).toMatchObject({ method: 'POST', path: '/periodichealth-service/menstrualcycle/dailylog/2026-09-01' });
    expect(client.requests[0]?.body).toEqual({
      calendarDate: '2026-09-01', symptoms: ['CRAMPS', 'FATIGUE'], moods: ['FINE'], flow: 'MEDIUM', discharge: ['CREAMY'], sexDrive: 'LOW',
      sexualActivity: 'PROTECTED', notes: 'hello', ovulationDay: true, reportTimestamp: '2026-09-16T12:00:00.000', userProfilePk: 42,
    });
    await runner.run('update_menstrual_daily_log', { body: { date: '2026-09-01', symptoms: [], moods: [], discharge: [], notes: '' } });
    expect(client.requests[1]?.body).toEqual({ calendarDate: '2026-09-01', notes: '', ovulationDay: false, reportTimestamp: '2026-09-16T12:00:00.000', userProfilePk: 42 });
    await expect(runner.run('update_menstrual_daily_log', { body: { date: '2026-09-01' } })).rejects.toThrow(/at least one daily-log field/);
    await expect(runner.run('update_menstrual_daily_log', { body: { date: '2026-09-01', flow: 'SPOTTING' } })).rejects.toThrow(/flow must be one of/);
    await expect(runner.run('update_menstrual_daily_log', { body: { date: '2026-09-01', discharge: ['NO_DISCHARGE', 'CREAMY'] } })).rejects.toThrow(/NO_DISCHARGE/);
    await expect(runner.run('update_menstrual_daily_log', { body: { date: '2026-09-01', symptoms: ['HEARTBURN'] } })).rejects.toThrow(/symptoms\[0\]/);
  });

  it('update_menstrual_calendar validates period groups and adds today, timestamp and profile id', async () => {
    freezeClock('2026-09-16T12:00:00Z');
    const { client, runner } = await fakeRunner();
    await runner.run('update_menstrual_calendar', { body: { startDate: '2026-09-01', endDate: '2026-09-10', cycleDatesLists: [['2026-09-01', '2026-09-02'], ['2026-09-08']], todayCalendarDate: '2026-09-16' } });
    expect(client.requests[0]).toMatchObject({ method: 'POST', path: '/periodichealth-service/menstrualcycle/calendarupdates' });
    expect(client.requests[0]?.body).toEqual({
      todayCalendarDate: '2026-09-16', startDate: '2026-09-01', endDate: '2026-09-10', reportTimestamp: '2026-09-16T12:00:00.000',
      cycleDatesLists: [['2026-09-01', '2026-09-02'], ['2026-09-08']], futureEditsByFE: true, userProfilePk: 42,
    });
    await expect(runner.run('update_menstrual_calendar', { body: { startDate: '2026-09-01', endDate: '2026-09-10', cycleDatesLists: [['2026-09-01', '2026-09-03']] } })).rejects.toThrow(/consecutive/);
    await expect(runner.run('update_menstrual_calendar', { body: { startDate: '2026-09-01', endDate: '2026-09-05', cycleDatesLists: [['2026-09-08']] } })).rejects.toThrow(/within startDate and endDate/);
  });

  it('init_menstrual_cycle_setup and confirm_menstrual_period_start post the front-end shapes', async () => {
    freezeClock('2026-09-16T12:00:00Z');
    const { client, runner } = await fakeRunner();
    await runner.run('init_menstrual_cycle_setup', { body: { periodStartDate: '2026-08-01', periodLength: 5, cycleLength: 28 } });
    await runner.run('confirm_menstrual_period_start', { body: { date: '2026-09-08', periodLength: '4', cycleLength: 28, predictedCycle: true } });
    expect(client.requests.map((request) => [line(request), request.body])).toEqual([
      ['POST /periodichealth-service/menstrualcycle/initCycleSetup', { periodStartDate: '2026-08-01', periodLength: 5, cycleLength: 28, reportTimestamp: '2026-09-16T12:00:00.000', userProfilePk: 42 }],
      ['POST /periodichealth-service/menstrualcycle/2026-09-08', {
        periodStartDate: '2026-09-08', periodLength: 4, cycleLength: 28, predictedCycle: true, hasSpecifiedCycleLength: true,
        hasSpecifiedPeriodLength: true, reportTimestamp: '2026-09-16T12:00:00.000', userProfilePk: 42,
      }],
    ]);
    await expect(runner.run('init_menstrual_cycle_setup', { body: { periodStartDate: '2026-08-01', periodLength: 0, cycleLength: 28 } })).rejects.toThrow(/positive integer/);
  });
});

describe('golf', () => {
  const routes: Route[] = [() => jsonResponse({ holeShots: [] })];

  it('get_golf_shot_data normalises commas to dashes and omits the filter by default', async () => {
    const { client, runner } = await fakeRunner({ routes });
    await runner.run('get_golf_shot_data', { params: { scorecardId: 12345 } });
    await runner.run('get_golf_shot_data', { params: { scorecardId: 12345, holeNumbers: '1, 2, 3' } });
    await runner.run('get_golf_shot_data', { params: { scorecardId: 12345, holeNumbers: [4, 5] } });
    expect(client.requests.map((request) => request.query)).toEqual([{}, { 'hole-numbers': '1-2-3' }, { 'hole-numbers': '4-5' }]);
    expect(client.requests[0]?.path).toBe('/gcs-golfcommunity/api/v2/shot/scorecard/12345/hole');
  });

  it('get_golf_shot_data returns all holes when any hole is 10-18 and rejects invalid holes', async () => {
    const { client, runner } = await fakeRunner({ routes });
    await runner.run('get_golf_shot_data', { params: { scorecardId: 12345, holeNumbers: '4-10-11-13' } });
    expect(client.requests[0]?.query).toEqual({});
    await expect(runner.run('get_golf_shot_data', { params: { scorecardId: 12345, holeNumbers: '19' } })).rejects.toThrow(/holes 1-18/);
    await expect(runner.run('get_golf_shot_data', { params: { scorecardId: 12345, holeNumbers: '1,2&foo=bar' } })).rejects.toThrow(/holes 1-18/);
  });
});
