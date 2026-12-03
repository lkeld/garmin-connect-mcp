import { z } from 'zod';
import { ExerciseCatalog, type CatalogKind } from '../../garmin/exercises.js';
import { parseBody } from '../../garmin/operations.js';
import { buildWorkout, describeWorkout, verifyWorkout, workoutSpecSchema, type WorkoutSpec } from '../../garmin/workouts.js';
import { runData, type ToolContext, type ToolRegistrar } from '../context.js';
import { dateSchema } from './dates.js';

type AnyRecord = Record<string, unknown>;
const record = (value: unknown): AnyRecord => (value && typeof value === 'object' && !Array.isArray(value) ? value as AnyRecord : {});
const workoutIdSchema = z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]);

/**
 * The advertised schema stays small (some clients cap tool schemas at ~5 KB); the full step
 * grammar is in the description and garmin://guide/workouts, and is validated strictly server-side.
 */
const STEP_GRAMMAR = 'Step: {"kind": warmup|interval|recovery|rest|cooldown|other|walk|swim|drill, one duration: "duration":"10:00"|"distance":"800m"|"reps":10|"calories":50|"lapButton":true|"untilHeartRate":{"below":130}|"sendOff":"2:00"(swim rest), optional "target": {"type": pace|heart_rate_zone|heart_rate|power_zone|power|power_percent_ftp|cadence|speed|swim_pace|swim_effort|css_offset|walk_effort, "zone"|"min"/"max"|"value", "unit"}, strength-type sports: "exercise":"barbell bench press" or "BENCH_PRESS/BARBELL_BENCH_PRESS", "weight":60 or {"value":135,"unit":"lb"}, "sets":3, "restBetweenSets":"90s"; swimming: "stroke","drill","equipment"; "notes"}. Repeat: {"kind":"repeat","times":6,"skipLastRest":true,"steps":[...]} (HIIT AMRAP: "untilTime":"10:00").';
const workoutInput = {
  name: z.string().min(1).max(256),
  sport: z.string().min(2).max(40).describe('running, cycling, swimming, strength_training, cardio_training, hiit, yoga, pilates, mobility, rucking, other, or multi_sport'),
  description: z.string().max(2000).optional(),
  poolLength: z.union([z.number().positive(), z.string().max(10)]).optional().describe('Swimming pool length, e.g. "25m" or "25yd"'),
  steps: z.array(z.record(z.string(), z.unknown())).min(1).max(100).optional().describe('Steps in order (see the step format in the tool description)'),
  segments: z.array(z.object({ sport: z.string().min(2).max(40), steps: z.array(z.record(z.string(), z.unknown())).min(1).max(100) })).min(2).max(25).optional().describe('multi_sport only: one leg per entry'),
};

export const WORKOUT_GUIDE = `# Building Garmin workouts with garmin_create_workout

A workout has a name, a sport and steps. Steps run in order; wrap intervals in a repeat.

Sports: running, cycling, swimming (pool), strength_training, cardio_training, hiit, yoga, pilates, mobility, rucking, other, multi_sport (use "segments", one per leg). Garmin has no hiking or e-bike workouts.

## Step
- kind: warmup | interval | recovery | rest | cooldown | other; walk (run/walk workouts); swim and drill (swimming)
- one duration: duration "10:00" / "45s" · distance "800m" / "5km" / "1mi" / "100yd" · reps 10 · calories 50 · lapButton true · untilHeartRate {"below":130} · untilPower {"above":250} (cycling) · sendOff "2:00" (swim rest)
- target (optional):
  - {"type":"pace","min":"4:50","max":"4:30","unit":"km"} (either order; unit km or mi)
  - {"type":"heart_rate_zone","zone":2} · {"type":"heart_rate","min":140,"max":155}
  - {"type":"power_zone","zone":4} · {"type":"power","min":250,"max":280} · {"type":"power_percent_ftp","min":88,"max":94}
  - {"type":"cadence","min":85,"max":95} · {"type":"speed","min":30,"max":33,"unit":"kmh"}
  - swimming: {"type":"swim_pace","value":"1:45","unit":"100m"} · {"type":"swim_effort","value":"hard"} · {"type":"css_offset","value":3}
  - walk steps: {"type":"walk_effort","value":"brisk"}
- strength/cardio/HIIT/yoga/pilates/mobility: exercise "BENCH_PRESS/BARBELL_BENCH_PRESS" (or a name like "barbell bench press"; find keys with garmin_search_exercises), weight 60 or {"value":135,"unit":"lb"}, sets 3 + restBetweenSets "90s"
- swimming: stroke any|free|back|breast|fly|im|mixed|drill, drill kick|pull|drill, equipment fins|kickboard|paddles|pull_buoy|snorkel; set poolLength "25m" on the workout
- notes: text shown on the watch

## Repeat
{"kind":"repeat","times":6,"skipLastRest":true,"steps":[...]} — 2-40 rounds, nest at most twice. HIIT AMRAP: {"kind":"repeat","untilTime":"10:00","steps":[...]}.

## Examples
Run intervals:
{"name":"6x800m","sport":"running","steps":[{"kind":"warmup","duration":"10:00","target":{"type":"heart_rate_zone","zone":2}},{"kind":"repeat","times":6,"steps":[{"kind":"interval","distance":"800m","target":{"type":"pace","min":"4:10","max":"4:00","unit":"km"}},{"kind":"recovery","duration":"90s"}]},{"kind":"cooldown","lapButton":true}]}

Strength:
{"name":"Push day","sport":"strength_training","steps":[{"kind":"warmup","duration":"5:00","exercise":"CARDIO/JUMPING_JACKS"},{"kind":"interval","exercise":"barbell bench press","reps":8,"weight":60,"sets":3,"restBetweenSets":"90s"},{"kind":"interval","exercise":"PUSH_UP/PUSH_UP","reps":15,"sets":3,"restBetweenSets":"60s"}]}

Pool swim:
{"name":"Swim 1500","sport":"swimming","poolLength":"25m","steps":[{"kind":"warmup","distance":"200m","stroke":"free"},{"kind":"repeat","times":10,"steps":[{"kind":"swim","distance":"100m","stroke":"free","target":{"type":"swim_pace","value":"1:50"}},{"kind":"rest","duration":"20s"}]},{"kind":"cooldown","distance":"100m","stroke":"any"}]}
`;

const EXERCISE_SPORTS = { strength_training: 'Exercises', cardio_training: 'Exercises', hiit: 'Exercises', yoga: 'Yoga', pilates: 'Pilates', mobility: 'Mobility' } as const satisfies Record<string, CatalogKind>;

export function registerWorkoutTools(tool: ToolRegistrar, context: ToolContext): void {
  const catalog = new ExerciseCatalog(context.paths);
  const paceUnit = async (): Promise<'km' | 'mi'> => {
    try {
      const system = (await context.client.profile()).measurementSystem ?? '';
      return /statute/i.test(system) ? 'mi' : 'km';
    } catch {
      return 'km';
    }
  };
  const fetchWorkout = async (workoutId: string): Promise<unknown> => runData(context, 'get_workout_by_id', { params: { workoutId } });
  const sendToDevice = async (workoutId: string, deviceId?: string | number): Promise<AnyRecord> => {
    let device = deviceId;
    if (device === undefined) {
      const lastUsed = record(await runData(context, 'get_device_last_used'));
      device = (lastUsed.userDeviceId ?? lastUsed.deviceId) as number | undefined;
      if (device === undefined) throw new Error('No Garmin device found to send to. Pass deviceId (see garmin_read get_devices).');
    }
    const workout = record(await fetchWorkout(workoutId));
    const message = [{
      deviceId: Number(device),
      messageUrl: `workout-service/workout/FIT/${workoutId}`,
      messageType: 'workouts',
      messageName: workout.workoutName ?? 'Workout',
      groupName: null,
      priority: 1,
      fileType: 'FIT',
      metaDataId: Number(workoutId),
    }];
    const response = await context.runner.send(context.runner.definition('push_workout_to_device'), { body: message });
    const queued = parseBody(response);
    return { deviceId: Number(device), queued: Array.isArray(queued) ? queued.length > 0 : true, note: 'The workout appears on the watch at its next sync.' };
  };

  tool('garmin_list_workouts', {
    title: 'List workouts',
    description: 'Workouts saved in the Garmin Connect workout library (newest changes first), optionally filtered by sport or name.',
    effect: 'read',
    input: {
      search: z.string().max(120).optional().describe('Text to find in workout names'),
      sport: z.string().max(40).optional().describe('e.g. running, cycling, swimming, strength_training'),
      limit: z.number().int().min(1).max(100).default(30),
      offset: z.number().int().min(0).default(0),
    },
  }, async ({ search, sport, limit, offset }) => {
    const data = await runData(context, 'get_workouts', {
      params: { start: offset, limit: search ? 100 : limit, orderBy: 'UPDATE_DATE', orderSeq: 'DESC', ...(sport ? { sportTypeKey: [sport] } : {}) },
    });
    const list = (Array.isArray(data) ? data : []).map(record);
    const filtered = search ? list.filter((item) => String(item.workoutName ?? '').toLowerCase().includes(search.toLowerCase())).slice(0, limit) : list;
    return {
      count: filtered.length,
      workouts: filtered.map((item) => ({
        workoutId: item.workoutId,
        name: item.workoutName,
        sport: record(item.sportType).sportTypeKey,
        ...(item.description ? { description: item.description } : {}),
        ...(Number(item.estimatedDurationInSecs) > 1 ? { estimatedMinutes: Math.round(Number(item.estimatedDurationInSecs) / 60) } : {}),
        updated: item.updatedDate ?? item.createdDate,
      })),
    };
  });

  tool('garmin_get_workout', {
    title: 'Get a workout',
    description: 'One workout with its steps in a readable form (durations, paces, targets, exercises). The readable form can be edited and passed to garmin_update_workout.',
    effect: 'read',
    input: { workoutId: workoutIdSchema, format: z.enum(['readable', 'garmin']).default('readable') },
  }, async ({ workoutId, format }) => {
    const raw = await fetchWorkout(String(workoutId));
    return format === 'garmin' ? raw : describeWorkout(raw, await paceUnit());
  });

  const buildOrExplain = async (spec: unknown) => buildWorkout(workoutSpecSchema.parse(spec) as WorkoutSpec, { catalog, paceUnit: await paceUnit() });

  tool('garmin_create_workout', {
    title: 'Create a workout',
    description: `Create a structured workout (run, bike, pool swim, strength, cardio, HIIT, yoga, pilates, mobility, rucking, multisport) in the Garmin Connect library, optionally schedule it and send it to the watch. ${STEP_GRAMMAR} Example: {"name":"6x800m","sport":"running","steps":[{"kind":"warmup","duration":"10:00"},{"kind":"repeat","times":6,"steps":[{"kind":"interval","distance":"800m","target":{"type":"pace","min":"4:10","max":"4:00","unit":"km"}},{"kind":"recovery","duration":"90s"}]},{"kind":"cooldown","lapButton":true}]}. More examples: resource garmin://guide/workouts. Confirm the plan with the user first if anything is ambiguous.`,
    effect: 'write',
    additive: true,
    input: {
      ...workoutInput,
      scheduleDate: dateSchema.optional().describe('Also put it on the Garmin calendar on this date'),
      sendToDevice: z.boolean().default(false).describe('Also send it to the user\'s most recently used Garmin device'),
    },
  }, async ({ scheduleDate, sendToDevice: send, ...spec }) => {
    const built = await buildOrExplain(spec);
    const created = record(parseBody(await context.runner.send(context.runner.definition('upload_workout'), { body: built.body })));
    const workoutId = String(created.workoutId ?? '');
    if (!workoutId) throw new Error('Garmin did not return a workout ID');
    const stored = await fetchWorkout(workoutId).catch(() => created);
    const issues = verifyWorkout(built.body, stored);
    const result: AnyRecord = {
      created: true,
      workoutId: Number(workoutId),
      name: record(stored).workoutName ?? spec.name,
      link: `https://connect.garmin.com/modern/workout/${workoutId}`,
      steps: built.stepCount,
      ...(built.exercises.length ? { exercises: built.exercises.map(({ input, category, exerciseName, displayName }) => ({ requested: input, used: `${category}/${exerciseName}`, name: displayName })) } : {}),
      ...(built.warnings.length ? { warnings: built.warnings } : {}),
      verification: issues.length ? { ok: false, issues } : { ok: true },
    };
    if (scheduleDate) {
      const schedule = record(parseBody(await context.runner.send(context.runner.definition('schedule_workout'), { params: { workoutId }, body: { date: scheduleDate } })));
      result.scheduled = { date: scheduleDate, scheduledWorkoutId: schedule.workoutScheduleId ?? null };
    }
    if (send) {
      try {
        result.sentToDevice = await sendToDevice(workoutId);
      } catch (error) {
        result.sentToDevice = { error: error instanceof Error ? error.message : 'Could not send to the device' };
      }
    }
    return result;
  });

  tool('garmin_update_workout', {
    title: 'Update a workout',
    description: `Replace an existing workout's name, description and steps (Garmin replaces the whole workout; scheduled copies keep pointing at it). Get it with garmin_get_workout (readable form), edit, then pass the full spec here. ${STEP_GRAMMAR}`,
    effect: 'write',
    input: { workoutId: workoutIdSchema, ...workoutInput },
  }, async ({ workoutId, ...spec }) => {
    const built = await buildOrExplain(spec);
    const id = String(workoutId);
    await fetchWorkout(id);
    await context.runner.send(context.runner.definition('update_workout'), { params: { workoutId: id }, body: { ...built.body, workoutId: Number(id) } });
    const stored = await fetchWorkout(id);
    const issues = verifyWorkout(built.body, stored);
    return { updated: true, workoutId: Number(id), steps: built.stepCount, ...(built.warnings.length ? { warnings: built.warnings } : {}), verification: issues.length ? { ok: false, issues } : { ok: true } };
  });

  tool('garmin_schedule_workout', {
    title: 'Schedule, move or remove a workout on the calendar',
    description: 'Put a library workout on the Garmin calendar (schedule), move a scheduled workout to another date (move), or take it off the calendar without deleting the workout (remove). Scheduled workouts sync to the watch.',
    effect: 'write',
    input: {
      action: z.enum(['schedule', 'move', 'remove']).default('schedule'),
      workoutId: workoutIdSchema.optional().describe('For schedule'),
      scheduledWorkoutId: workoutIdSchema.optional().describe('For move/remove (from garmin_get_calendar or a previous schedule call)'),
      date: dateSchema.optional().describe('Target date for schedule/move'),
    },
  }, async ({ action, workoutId, scheduledWorkoutId, date }) => {
    if (action === 'schedule') {
      if (workoutId === undefined || !date) throw new Error('schedule needs workoutId and date');
      const schedule = record(parseBody(await context.runner.send(context.runner.definition('schedule_workout'), { params: { workoutId: String(workoutId) }, body: { date } })));
      return { scheduled: true, date, scheduledWorkoutId: schedule.workoutScheduleId ?? null, workoutId: Number(workoutId) };
    }
    if (scheduledWorkoutId === undefined) throw new Error(`${action} needs scheduledWorkoutId`);
    if (action === 'move') {
      if (!date) throw new Error('move needs date');
      await context.runner.send(context.runner.definition('reschedule_workout'), { params: { scheduledWorkoutId: String(scheduledWorkoutId) }, body: { calendarDate: date } });
      return { moved: true, scheduledWorkoutId: Number(scheduledWorkoutId), date };
    }
    await context.runner.send(context.runner.definition('unschedule_workout'), { params: { scheduledWorkoutId: String(scheduledWorkoutId) } });
    return { removed: true, scheduledWorkoutId: Number(scheduledWorkoutId), note: 'The workout itself is still in the library.' };
  });

  tool('garmin_send_workout_to_device', {
    title: 'Send a workout to the watch',
    description: 'Queue a library workout for delivery to a Garmin device (default: the most recently used one). It arrives at the next sync.',
    effect: 'write',
    additive: true,
    input: { workoutId: workoutIdSchema, deviceId: workoutIdSchema.optional() },
  }, async ({ workoutId, deviceId }) => sendToDevice(String(workoutId), deviceId));

  tool('garmin_search_exercises', {
    title: 'Search Garmin exercises',
    description: 'Find exercise keys for strength, cardio, HIIT, yoga, pilates and mobility workouts (Garmin only accepts names from its own catalog).',
    effect: 'read',
    requiresAccount: false,
    input: {
      query: z.string().min(1).max(120).describe('e.g. "goblet squat", "plank", "downward dog"'),
      sport: z.enum(['strength_training', 'cardio_training', 'hiit', 'yoga', 'pilates', 'mobility']).default('strength_training'),
      limit: z.number().int().min(1).max(50).default(12),
    },
  }, async ({ query, sport, limit }) => {
    const matches = await catalog.search(query, EXERCISE_SPORTS[sport], limit);
    return {
      matches: matches.map((entry) => ({ exercise: `${entry.category}/${entry.exerciseName}`, name: entry.displayName, ...(entry.isBodyWeight ? { bodyweight: true } : {}), ...(entry.muscles ? { muscles: entry.muscles } : {}) })),
      ...(matches.length ? {} : { hint: 'No match. Try fewer or different words, or list categories by searching a category name like "squat" or "row".' }),
    };
  });
}
