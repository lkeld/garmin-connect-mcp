import { z } from 'zod';
import { gather, runData, type ToolContext, type ToolRegistrar } from '../context.js';
import { dateSchema, trimSeries } from './dates.js';

type AnyRecord = Record<string, unknown>;
const record = (value: unknown): AnyRecord => (value && typeof value === 'object' && !Array.isArray(value) ? value as AnyRecord : {});
const round = (value: unknown, digits = 2): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : undefined);

function pace(speed: unknown, perKm = true): string | undefined {
  if (typeof speed !== 'number' || !(speed > 0.3)) return undefined;
  const seconds = (perKm ? 1000 : 1609.344) / speed;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.round(seconds - minutes * 60)).padStart(2, '0')}`;
}

const PACE_SPORTS = /running|walking|hiking|trail|treadmill|track|ultra|swim/;

/** Compact, consistently named view of an activity list item or activity summary. */
export function summarizeActivity(raw: unknown): AnyRecord {
  const activity = record(raw);
  const summary = record(activity.summaryDTO);
  const pick = (key: string): unknown => activity[key] ?? summary[key];
  const type = record(activity.activityType ?? activity.activityTypeDTO);
  const typeKey = typeof type.typeKey === 'string' ? type.typeKey : undefined;
  const speed = pick('averageSpeed');
  const output: AnyRecord = {
    activityId: activity.activityId,
    name: activity.activityName,
    type: typeKey,
    start: pick('startTimeLocal'),
    distanceKm: round(Number(pick('distance')) / 1000),
    durationMin: round(Number(pick('duration')) / 60, 1),
    movingMin: round(Number(pick('movingDuration')) / 60, 1),
    elevationGainM: round(pick('elevationGain'), 0),
    avgHr: round(pick('averageHR'), 0),
    maxHr: round(pick('maxHR'), 0),
    calories: round(pick('calories'), 0),
    avgSpeedKmh: typeof speed === 'number' ? round(speed * 3.6, 1) : undefined,
    avgPacePerKm: typeKey && PACE_SPORTS.test(typeKey) ? pace(speed) : undefined,
    avgPower: round(pick('avgPower') ?? pick('averagePower'), 0),
    normalizedPower: round(pick('normPower') ?? pick('normalizedPower'), 0),
    avgCadence: round(pick('averageRunningCadenceInStepsPerMinute') ?? pick('averageBikingCadenceInRevPerMinute') ?? pick('averageRunCadence'), 0),
    aerobicTrainingEffect: round(pick('aerobicTrainingEffect'), 1),
    anaerobicTrainingEffect: round(pick('anaerobicTrainingEffect'), 1),
    trainingLoad: round(pick('activityTrainingLoad'), 0),
    perceivedEffort: typeof pick('directWorkoutRpe') === 'number' ? Number(pick('directWorkoutRpe')) / 10 : undefined,
    feel: typeof pick('directWorkoutFeel') === 'number' ? FEEL_LABELS[Number(pick('directWorkoutFeel'))] : undefined,
    favorite: record(activity.metadataDTO).favorite ?? activity.favorite,
    location: activity.locationName,
    description: activity.description,
  };
  return Object.fromEntries(Object.entries(output).filter(([, value]) => value !== undefined && value !== null && !(typeof value === 'number' && Number.isNaN(value))));
}

const FEEL_LABELS: Record<number, string> = { 0: 'very_weak', 25: 'weak', 50: 'normal', 75: 'strong', 100: 'very_strong' };
const FEEL_VALUES: Record<string, number> = { very_weak: 0, weak: 25, normal: 50, strong: 75, very_strong: 100 };
const PRIVACY: Record<string, { typeId: number; typeKey: string }> = {
  public: { typeId: 1, typeKey: 'public' },
  private: { typeId: 2, typeKey: 'private' },
  connections: { typeId: 3, typeKey: 'subscribers' },
};

const ACTIVITY_INCLUDES = ['details', 'splits', 'laps', 'typed_splits', 'split_summaries', 'hr_zones', 'power_zones', 'weather', 'exercise_sets', 'gear', 'images'] as const;

export function registerActivityTools(tool: ToolRegistrar, context: ToolContext): void {
  tool('garmin_list_activities', {
    title: 'List activities',
    description: 'Find activities (runs, rides, swims, strength, walks, ...) by date range, type or text, newest first. Returns compact summaries with distance, duration, pace/speed, heart rate, power and training effect; use garmin_get_activity for full details.',
    effect: 'read',
    input: {
      startDate: dateSchema.optional(),
      endDate: dateSchema.optional(),
      activityType: z.string().max(80).optional().describe('Garmin type key, e.g. running, trail_running, cycling, road_biking, indoor_cycling, lap_swimming, strength_training, walking, hiking, yoga'),
      search: z.string().max(200).optional().describe('Text to find in activity names'),
      limit: z.number().int().min(1).max(100).default(20),
      offset: z.number().int().min(0).default(0),
      sortOrder: z.enum(['asc', 'desc']).optional(),
      detail: z.enum(['summary', 'full']).default('summary'),
    },
  }, async ({ startDate, endDate, activityType, search, limit, offset, sortOrder, detail }) => {
    const data = await runData(context, 'search_activities', {
      params: {
        start: offset, limit,
        ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}),
        ...(activityType ? { activityType } : {}), ...(search ? { search } : {}), ...(sortOrder ? { sortOrder } : {}),
      },
    });
    const list = Array.isArray(data) ? data : Array.isArray(record(data).activityList) ? record(data).activityList as unknown[] : [];
    return {
      count: list.length,
      ...(list.length === limit ? { nextOffset: offset + limit } : {}),
      activities: detail === 'full' ? list : list.map(summarizeActivity),
    };
  });

  tool('garmin_get_activity', {
    title: 'Activity details',
    description: 'Everything about one activity: summary plus optional splits/laps, heart-rate and power zones, weather, strength exercise sets, gear, photos and the detailed chart data.',
    effect: 'read',
    input: {
      activityId: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]),
      include: z.array(z.enum(ACTIVITY_INCLUDES)).max(ACTIVITY_INCLUDES.length).default(['splits', 'hr_zones']).describe('Extra sections to load'),
      detail: z.enum(['summary', 'full']).default('summary').describe('"summary" condenses long chart series'),
    },
  }, async ({ activityId, include, detail }) => {
    const id = String(activityId);
    const loaders: Record<string, () => Promise<unknown>> = {
      activity: () => runData(context, 'get_activity', { params: { activityId: id } }),
    };
    const sections: Record<(typeof ACTIVITY_INCLUDES)[number], () => Promise<unknown>> = {
      details: () => runData(context, 'get_activity_details', { params: { activityId: id, maxChartSize: detail === 'full' ? 2000 : 400, maxPolylineSize: detail === 'full' ? 4000 : 200 } }),
      splits: () => runData(context, 'get_activity_splits', { params: { activityId: id } }),
      laps: () => runData(context, 'get_activity_laps', { params: { activityId: id } }),
      typed_splits: () => runData(context, 'get_activity_typed_splits', { params: { activityId: id } }),
      split_summaries: () => runData(context, 'get_activity_split_summaries', { params: { activityId: id } }),
      hr_zones: () => runData(context, 'get_activity_hr_in_timezones', { params: { activityId: id } }),
      power_zones: () => runData(context, 'get_activity_power_in_timezones', { params: { activityId: id } }),
      weather: () => runData(context, 'get_activity_weather', { params: { activityId: id } }),
      exercise_sets: () => runData(context, 'get_activity_exercise_sets', { params: { activityId: id } }),
      gear: () => runData(context, 'get_activity_gear', { params: { activityId: id } }),
      images: () => runData(context, 'get_activity_images', { params: { activityId: id } }),
    };
    for (const name of include) loaders[name] = sections[name];
    const result = await gather(loaders);
    const activity = result.activity;
    if (activity && typeof activity === 'object' && 'unavailable' in activity) throw new Error(String((activity as { unavailable: unknown }).unavailable));
    const output = { overview: summarizeActivity(activity), ...result };
    return detail === 'full' ? output : trimSeries(output, 60);
  });

  tool('garmin_update_activity', {
    title: 'Edit an activity',
    description: 'Change an activity\'s name, description, activity type, event type, privacy, favorite flag, perceived effort (1-10) or how it felt. Only the fields you pass are changed. The tool re-reads the activity afterwards and reports which changes Garmin kept.',
    effect: 'write',
    input: {
      activityId: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]),
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(5000).optional(),
      activityType: z.string().max(80).optional().describe('Garmin type key, e.g. trail_running, treadmill_running, gravel_cycling, indoor_cycling, hiking'),
      eventType: z.string().max(40).optional().describe('e.g. race, training, recreation, transportation, touring, uncategorized'),
      privacy: z.enum(['public', 'connections', 'private']).optional(),
      favorite: z.boolean().optional(),
      perceivedEffort: z.number().int().min(1).max(10).optional().describe('Rate of perceived exertion, 1 (very easy) to 10 (maximal)'),
      feel: z.enum(['very_weak', 'weak', 'normal', 'strong', 'very_strong']).optional(),
    },
  }, async ({ activityId, name, description, activityType, eventType, privacy, favorite, perceivedEffort, feel }) => {
    const id = String(activityId);
    const fields: AnyRecord = {};
    if (name !== undefined) fields.activityName = name;
    if (description !== undefined) fields.description = description;
    if (activityType) {
      const types = await runData(context, 'get_activity_types');
      const match = (Array.isArray(types) ? types : []).map(record).find((entry) => entry.typeKey === activityType);
      if (!match) throw new Error(`Unknown activity type "${activityType}". Use garmin_read with get_activity_types to list valid type keys.`);
      fields.activityTypeDTO = { typeId: match.typeId, typeKey: match.typeKey, parentTypeId: match.parentTypeId };
    }
    if (eventType) {
      const types = await runData(context, 'get_activity_event_types');
      const match = (Array.isArray(types) ? types : []).map(record).find((entry) => entry.typeKey === eventType);
      if (!match) throw new Error(`Unknown event type "${eventType}". Use garmin_read with get_activity_event_types to list them.`);
      fields.eventTypeDTO = { typeId: match.typeId, typeKey: match.typeKey };
    }
    if (privacy) fields.accessControlRuleDTO = PRIVACY[privacy];
    if (favorite !== undefined) fields.metadataDTO = { favorite };
    if (perceivedEffort !== undefined || feel !== undefined) {
      fields.summaryDTO = {
        ...(perceivedEffort !== undefined ? { directWorkoutRpe: perceivedEffort * 10 } : {}),
        ...(feel !== undefined ? { directWorkoutFeel: FEEL_VALUES[feel] } : {}),
      };
    }
    if (!Object.keys(fields).length) throw new Error('Pass at least one field to change');
    // Send the documented partial-update body directly (permission was checked by the tool wrapper).
    await context.runner.send(context.runner.definition('update_activity'), { params: { activityId: id }, body: { ...fields, activityId: id } });
    const after = summarizeActivity(await runData(context, 'get_activity', { params: { activityId: id } }));
    const kept: AnyRecord = {};
    if (name !== undefined) kept.name = after.name === name;
    if (description !== undefined) kept.description = (after.description ?? '') === description;
    if (activityType) kept.activityType = after.type === activityType;
    if (favorite !== undefined) kept.favorite = Boolean(after.favorite) === favorite;
    if (perceivedEffort !== undefined) kept.perceivedEffort = after.perceivedEffort === perceivedEffort;
    if (feel !== undefined) kept.feel = after.feel === feel;
    return { updated: true, verifiedChanges: kept, activity: after };
  });
}
