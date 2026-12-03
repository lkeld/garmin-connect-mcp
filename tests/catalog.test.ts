import { describe, expect, it } from 'vitest';
import { CATEGORIES, DATA_DELETING_OPERATIONS, ENDPOINTS, ENDPOINT_MAP, type EndpointDefinition } from '../src/garmin/catalog.js';
import { EXTENDED_ENDPOINTS } from '../src/garmin/catalog-extended.js';
import { fakeRunner } from './helpers/fakes.js';

const extended = new Set<EndpointDefinition>(EXTENDED_ENDPOINTS);
const base = ENDPOINTS.filter((endpoint) => !extended.has(endpoint));
const placeholders = (path: string) => [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1] as string);
/** The request an operation sends, apart from parameter values. */
const requestKey = (endpoint: EndpointDefinition) => `${endpoint.method} ${endpoint.path} ?${Object.keys(endpoint.params).sort().join('&')}`;
const signature = (endpoint: EndpointDefinition) => `${requestKey(endpoint)} body:${endpoint.body ?? ''}:${endpoint.bodyDescription ?? ''}`;
const family = (id: string) => id.split('.')[0] as string;

describe('endpoint catalog integrity', () => {
  it('has unique IDs, every category in use, and broad coverage', () => {
    expect(new Set(ENDPOINTS.map((endpoint) => endpoint.id)).size).toBe(ENDPOINTS.length);
    expect(CATEGORIES).toHaveLength(20);
    expect(new Set(ENDPOINTS.map((endpoint) => endpoint.category)).size).toBe(CATEGORIES.length);
    expect(base.length).toBeGreaterThanOrEqual(353);
    expect(EXTENDED_ENDPOINTS.length).toBeGreaterThanOrEqual(400);
    expect(ENDPOINTS.length).toBe(base.length + EXTENDED_ENDPOINTS.length);
    expect(ENDPOINTS.filter((endpoint) => endpoint.write).length).toBeGreaterThanOrEqual(230);
    expect(ENDPOINTS.filter((endpoint) => endpoint.effect === 'delete').length).toBeGreaterThanOrEqual(45);
    expect(ENDPOINTS.filter((endpoint) => endpoint.download).length).toBeGreaterThanOrEqual(11);
    const perCategory = (category: string) => ENDPOINTS.filter((endpoint) => endpoint.category === category).length;
    expect(perCategory('nutrition')).toBeGreaterThanOrEqual(40);
    expect(perCategory('social')).toBeGreaterThanOrEqual(90);
    expect(perCategory('challenges')).toBeGreaterThanOrEqual(35);
    expect(perCategory('segments')).toBeGreaterThanOrEqual(18);
  });

  it('uses snake_case IDs and documents every operation and body', () => {
    for (const endpoint of ENDPOINTS) {
      expect(endpoint.id, endpoint.id).toMatch(/^[a-z][a-z0-9_]*(\.[a-z0-9-]+)?$/);
      expect(endpoint.title.trim().length, endpoint.id).toBeGreaterThan(0);
      expect(endpoint.description.trim().length, endpoint.id).toBeGreaterThan(10);
      if (endpoint.body && endpoint.body !== 'download') expect(endpoint.bodyDescription?.trim().length ?? 0, endpoint.id).toBeGreaterThan(0);
      expect(ENDPOINT_MAP[endpoint.id]).toBe(endpoint);
    }
  });

  it('declares every path placeholder and uses safe path forms', () => {
    for (const endpoint of ENDPOINTS) {
      const names = new Set(placeholders(endpoint.path).filter((name) => name !== 'domain'));
      expect(new Set(endpoint.pathParams.filter((name) => name !== 'domain')), endpoint.id).toEqual(names);
      expect(endpoint.path.startsWith('/') || endpoint.path.startsWith('https://ghs.{domain}/'), endpoint.id).toBe(true);
      expect(endpoint.path, endpoint.id).not.toMatch(/[?#\\\s]|\/\/(?!ghs\.)|\/\.\.?(\/|$)/);
      for (const name of names) expect(name, endpoint.id).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
      for (const name of Object.keys(endpoint.params)) expect(endpoint.pathParams, `${endpoint.id}.${name}`).not.toContain(name);
    }
  });

  it('keeps each request variant distinct and never re-adds an existing request', () => {
    const families = new Map<string, Set<string>>();
    for (const endpoint of ENDPOINTS) {
      const seen = families.get(family(endpoint.id)) ?? new Set<string>();
      expect(seen.has(requestKey(endpoint)), `${endpoint.id} repeats a request of its ID set`).toBe(false);
      seen.add(requestKey(endpoint));
      families.set(family(endpoint.id), seen);
    }
    const baseRequests = new Set(base.map(requestKey));
    const baseSignatures = new Set(base.map(signature));
    const extendedSignatures = new Set<string>();
    for (const endpoint of EXTENDED_ENDPOINTS) {
      expect(baseSignatures.has(signature(endpoint)), `${endpoint.id} duplicates a catalog.ts operation`).toBe(false);
      expect(extendedSignatures.has(signature(endpoint)), `${endpoint.id} duplicates another extended operation`).toBe(false);
      extendedSignatures.add(signature(endpoint));
      // Only body variants (writes such as set_activity_privacy) may reuse an existing method and path.
      if (baseRequests.has(requestKey(endpoint))) expect(endpoint.write && endpoint.body === 'json', `${endpoint.id} re-adds an existing request`).toBe(true);
    }
    const reads = new Map<string, string>();
    for (const endpoint of EXTENDED_ENDPOINTS.filter((candidate) => !candidate.write)) {
      expect(reads.get(requestKey(endpoint)), `${endpoint.id} repeats a read`).toBeUndefined();
      reads.set(requestKey(endpoint), endpoint.id);
    }
  });

  it('derives the permission effect from write flags and the data-deleting list', () => {
    const ids = new Set(ENDPOINTS.map((endpoint) => endpoint.id));
    for (const id of DATA_DELETING_OPERATIONS) {
      expect(ids.has(id), `${id} is listed as data-deleting but is not in the catalog`).toBe(true);
      expect(ENDPOINT_MAP[id], id).toMatchObject({ method: 'DELETE', write: true, destructive: true, effect: 'delete' });
    }
    for (const endpoint of ENDPOINTS) {
      const expected = !endpoint.write ? 'read' : DATA_DELETING_OPERATIONS.has(endpoint.id) ? 'delete' : 'write';
      expect(endpoint.effect, endpoint.id).toBe(expected);
      expect(endpoint.destructive && !endpoint.write, endpoint.id).toBe(false);
      expect(endpoint.body === 'download' && !endpoint.download, endpoint.id).toBe(false);
      if (endpoint.download) expect(endpoint, endpoint.id).toMatchObject({ method: 'GET', write: false });
      if (['DELETE', 'PATCH', 'PUT'].includes(endpoint.method)) expect(endpoint.write, `${endpoint.id} changes data with ${endpoint.method}`).toBe(true);
    }
  });

  it('uses semantic write flags rather than HTTP verb assumptions', () => {
    expect(ENDPOINT_MAP.schedule_training_plan).toMatchObject({ method: 'GET', write: true, destructive: false });
    expect(ENDPOINT_MAP.search_training_plans).toMatchObject({ method: 'POST', write: false });
    expect(ENDPOINT_MAP.convert_activity_to_course).toMatchObject({ method: 'GET', write: false });
    for (const id of ['search_segments', 'get_segment_leaderboard', 'search_users', 'search_groups', 'get_dog_stats', 'get_course_elevation']) {
      expect(ENDPOINT_MAP[id], id).toMatchObject({ method: 'POST', write: false, effect: 'read' });
    }
    for (const id of ['unfollow_user', 'leave_group', 'unstar_segment', 'leave_badge_challenge', 'remove_favorite_food', 'restore_original_multisport_activity']) {
      expect(ENDPOINT_MAP[id], id).toMatchObject({ write: true, effect: 'write' });
    }
    for (const id of ['delete_food_logs', 'delete_comment', 'delete_custom_food', 'delete_nap', 'delete_personal_record', 'remove_device']) {
      expect(ENDPOINT_MAP[id]?.effect, id).toBe('delete');
    }
    expect(ENDPOINT_MAP.delete_food_logs).toMatchObject({ body: 'json', path: '/nutrition-service/food/logs/{date}' });
    expect(ENDPOINT_MAP.upload_activity_image).toMatchObject({ method: 'POST', body: 'multipart', write: true });
  });

  it('marks web-app-only requests and names a source for every addition', () => {
    for (const endpoint of base) expect(endpoint.verified, endpoint.id).not.toBe('web-app');
    for (const endpoint of EXTENDED_ENDPOINTS) {
      expect(['yes', 'yes-empty', 'not-documented', 'web-app'], endpoint.id).toContain(endpoint.verified);
      expect(endpoint.notes, endpoint.id).toMatch(/Source: /);
      // Requests seen only in Garmin's web-app code must say so, and only those may claim web-app status.
      const webAppOnly = /^Source: Garmin (Connect )?web app 5\.31\.2\.4/.test(endpoint.notes);
      expect(endpoint.verified === 'web-app', endpoint.id).toBe(webAppOnly);
    }
    expect(EXTENDED_ENDPOINTS.filter((endpoint) => endpoint.verified === 'web-app').length).toBeGreaterThan(100);
  });

  it('uses date sentinel defaults only on date parameters and today-defaults only for date path segments', () => {
    for (const endpoint of ENDPOINTS) {
      for (const [name, parameter] of Object.entries(endpoint.params)) {
        if (parameter.default === 'today' || parameter.default === '{startDate}') expect(parameter.type, `${endpoint.id}.${name}`).toBe('date');
      }
      // The runtime fills {date}/{end} with today when notes say so; the note must not appear elsewhere.
      if (/defaults? to today/i.test(endpoint.notes) && !Object.values(endpoint.params).some((parameter) => parameter.default === 'today')) {
        expect(/\{date\}|\{end\}/.test(endpoint.path), endpoint.id).toBe(true);
      }
    }
    expect(ENDPOINT_MAP.join_badge_challenge?.notes).toMatch(/date defaults to today/);
  });
});

describe('extended operations through the runtime', () => {
  it('fills own-account placeholders and today defaults, and keeps other users in their own placeholder', async () => {
    const { client, runner } = await fakeRunner();
    await runner.run('join_badge_challenge', { params: { challengeUuid: 'abc' } });
    expect(client.requests.at(-1)).toMatchObject({ method: 'POST', path: '/badgechallenge-service/badgeChallenge/abc/optIn/2026-11-23', body: {} });
    await runner.run('leave_group', { params: { groupId: 7 } });
    expect(client.requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/group-service/group/7/member/42' });
    await runner.run('get_manual_stress_readings', { params: { start: '2026-11-01', end: '2026-11-07' } });
    expect(client.requests.at(-1)?.path).toBe('/metrics-service/internal/manualstresslevel/daily/42/2026-11-01/2026-11-07');
    await runner.run('follow_user', { params: { userDisplayName: 'jane doe' } });
    expect(client.requests.at(-1)).toMatchObject({ method: 'POST', path: '/follower-service/follow/followings/jane%20doe' });
    await runner.run('get_health_status');
    expect(client.requests.at(-1)?.path).toBe('/healthstatus-service/healthstatus/summary/2026-11-23');
    await runner.run('get_dog_lifetime_stats');
    expect(client.requests.at(-1)?.query).toEqual({ metric: ['distance', 'duration'] });
  });

  it('sends read-only POST forms, PATCH bodies and DELETE bodies with the right permission class', async () => {
    const reader = await fakeRunner({ permissions: 'read' });
    await reader.runner.run('search_users', { body: { keyword: 'jane', start: 1, limit: 20 } }, 'read');
    expect(reader.client.requests.at(-1)).toMatchObject({ method: 'POST', path: '/usersearch-service/search/v3', query: { displayMutedStatus: true }, rawBody: 'keyword=jane&start=1&limit=20' });
    await expect(reader.runner.run('like_activity', { params: { activityId: 1 } })).rejects.toThrow(/read-only mode/);

    const writer = await fakeRunner({ permissions: 'write' });
    await writer.runner.run('set_activity_power_curve_exclusion', { params: { activityId: 5 }, body: { excludeFromPowerCurveReports: true } });
    expect(writer.client.requests.at(-1)).toMatchObject({ method: 'PATCH', path: '/activity-service/activity/5/powerCurve', body: { excludeFromPowerCurveReports: true } });
    await expect(writer.runner.run('delete_food_logs', { params: { date: '2026-11-20' }, body: { logIds: ['L1'] } })).rejects.toThrow(/Full access/);

    const full = await fakeRunner({ permissions: 'full' });
    await full.runner.run('delete_food_logs', { params: { date: '2026-11-20' }, body: { logIds: ['L1'] } }, 'delete');
    expect(full.client.requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/nutrition-service/food/logs/2026-11-20', body: { logIds: ['L1'] } });
  });
});
