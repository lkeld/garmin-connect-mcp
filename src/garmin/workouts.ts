/**
 * Structured-workout compiler: a compact, AI-friendly workout spec -> Garmin Connect's
 * workout-service JSON, and back. Encoding rules follow Garmin's own web designer
 * (Connect web app 5.31, public JS) and live-verified behaviour documented in
 * docs/WORKOUTS.md: numeric enum ids are authoritative, stepOrder is one global
 * depth-first counter, pace targets are m/s with the faster bound first, swim intensity
 * targets use the secondary fields, and weights are in kg/lb.
 */
import { z } from 'zod';
import { catalogForSport, ExerciseCatalogError, type ExerciseCatalog } from './exercises.js';

type Json = Record<string, unknown>;

export const SPORTS = {
  running: { id: 1, order: 1 },
  cycling: { id: 2, order: 2 },
  other: { id: 3, order: 13 },
  swimming: { id: 4, order: 4 },
  strength_training: { id: 5, order: 3 },
  cardio_training: { id: 6, order: 6 },
  yoga: { id: 7, order: 8 },
  pilates: { id: 8, order: 9 },
  hiit: { id: 9, order: 7 },
  multi_sport: { id: 10, order: 5 },
  mobility: { id: 11, order: 10 },
  rucking: { id: 13, order: 12 },
} as const;
export type Sport = keyof typeof SPORTS;

const SPORT_ALIASES: Record<string, Sport> = {
  run: 'running', running: 'running', trail_running: 'running', treadmill: 'running',
  bike: 'cycling', ride: 'cycling', cycling: 'cycling', biking: 'cycling', indoor_cycling: 'cycling',
  swim: 'swimming', swimming: 'swimming', pool_swim: 'swimming', lap_swimming: 'swimming',
  strength: 'strength_training', strength_training: 'strength_training', gym: 'strength_training', weights: 'strength_training',
  cardio: 'cardio_training', cardio_training: 'cardio_training',
  hiit: 'hiit', yoga: 'yoga', pilates: 'pilates',
  mobility: 'mobility', stretching: 'mobility',
  ruck: 'rucking', rucking: 'rucking',
  other: 'other', custom: 'other',
  multi_sport: 'multi_sport', multisport: 'multi_sport', triathlon: 'multi_sport', brick: 'multi_sport',
};

const STEP_TYPES = { warmup: 1, cooldown: 2, interval: 3, recovery: 4, rest: 5, repeat: 6, other: 7, main: 8 } as const;
const STEP_KEYS = Object.fromEntries(Object.entries(STEP_TYPES).map(([key, id]) => [id, key])) as Record<number, keyof typeof STEP_TYPES>;
const CONDITIONS = { 'lap.button': 1, time: 2, distance: 3, calories: 4, power: 5, 'heart.rate': 6, iterations: 7, 'fixed.rest': 8, 'fixed.repetition': 9, reps: 10 } as const;
type Condition = keyof typeof CONDITIONS;
const TARGETS = { 'no.target': 1, 'power.zone': 2, cadence: 3, 'heart.rate.zone': 4, 'speed.zone': 5, 'pace.zone': 6, 'swim.css.offset': 17, 'swim.instruction': 18, instruction: 19 } as const;
type TargetKey = keyof typeof TARGETS;
const STROKES = { any: 1, any_stroke: 1, choice: 1, backstroke: 2, back: 2, breaststroke: 3, breast: 3, drill: 4, fly: 5, butterfly: 5, free: 6, freestyle: 6, im: 7, individual_medley: 7, mixed: 8 } as const;
const STROKE_KEYS: Record<number, string> = { 1: 'any_stroke', 2: 'backstroke', 3: 'breaststroke', 4: 'drill', 5: 'fly', 6: 'free', 7: 'individual_medley', 8: 'mixed', 9: 'individual_medley_by_round', 10: 'reverse_individual_medley_by_round' };
const DRILLS = { kick: 1, pull: 2, drill: 3 } as const;
const EQUIPMENT = { fins: 1, kickboard: 2, paddles: 3, pull_buoy: 4, snorkel: 5 } as const;
const SWIM_EFFORT = { recovery: 1, very_easy: 2, easy: 3, moderate: 4, hard: 5, very_hard: 6, all_out: 7, fast: 8, ascend: 9, descend: 10 } as const;
const WALK_EFFORT = { easy: 3, brisk: 11, speed: 12 } as const;
const METER_UNIT = { unitId: 1, unitKey: 'meter', factor: 100 };
const YARD_UNIT = { unitId: 230, unitKey: 'yard', factor: 91.44 };
const KG_UNIT = { unitId: 8, unitKey: 'kilogram', factor: 1000 };
const LB_UNIT = { unitKey: 'pound' };

const sportObject = (sport: Sport) => ({ sportTypeId: SPORTS[sport].id, sportTypeKey: sport, displayOrder: SPORTS[sport].order });
const stepTypeObject = (key: keyof typeof STEP_TYPES) => ({ stepTypeId: STEP_TYPES[key], stepTypeKey: key, displayOrder: STEP_TYPES[key] });
const conditionObject = (key: Condition) => ({ conditionTypeId: CONDITIONS[key], conditionTypeKey: key, displayOrder: CONDITIONS[key], displayable: key !== 'iterations' });
const targetObject = (key: TargetKey) => ({ workoutTargetTypeId: TARGETS[key], workoutTargetTypeKey: key, displayOrder: TARGETS[key] });

// ---------------------------------------------------------------------------------------------
// Friendly input schema
// ---------------------------------------------------------------------------------------------

const number = z.number().finite();
const flexible = z.union([z.string().max(40), number]);

export const targetSpecSchema = z.object({
  type: z.enum(['pace', 'heart_rate_zone', 'heart_rate', 'power_zone', 'power', 'power_percent_ftp', 'cadence', 'speed', 'swim_pace', 'swim_effort', 'css_offset', 'walk_effort']),
  zone: z.number().int().min(1).max(7).optional().describe('Zone number (heart rate 1-5, power 1-7)'),
  min: flexible.optional().describe('Low end: bpm, watts, %FTP, rpm, km/h, or pace "4:50"'),
  max: flexible.optional().describe('High end: bpm, watts, %FTP, rpm, km/h, or pace "4:30"'),
  value: flexible.optional().describe('Single value: swim pace "1:45", css offset seconds, effort name'),
  unit: z.enum(['km', 'mi', '100m', '100yd', 'kmh', 'mph']).optional().describe('Pace per km|mi (default km); swim pace per 100m|100yd; speed kmh|mph'),
}).describe('Intensity target');
export type TargetSpec = z.infer<typeof targetSpecSchema>;

const STEP_KINDS = ['warmup', 'interval', 'recovery', 'rest', 'cooldown', 'other', 'walk', 'swim', 'drill'] as const;

export const stepSpecSchema = z.object({
  kind: z.enum(STEP_KINDS).describe('warmup, interval (work), recovery, rest, cooldown, other; walk (run/walk workouts); swim and drill (swimming)'),
  duration: flexible.optional().describe('Time: "10:00", "45s", "1:30:00" or seconds'),
  distance: flexible.optional().describe('Distance: "800m", "5km", "1mi", "100yd" or metres'),
  reps: z.number().int().min(1).max(999).optional(),
  calories: z.number().int().min(1).max(10_000).optional(),
  lapButton: z.boolean().optional().describe('Step ends when the lap button is pressed (default when no duration is given)'),
  untilHeartRate: z.object({ above: z.number().int().optional(), below: z.number().int().optional() }).optional().describe('End when heart rate goes above/below (bpm)'),
  untilPower: z.object({ above: z.number().int().optional(), below: z.number().int().optional() }).optional().describe('Cycling: end when power goes above/below (W)'),
  sendOff: flexible.optional().describe('Swimming rest: send-off interval, e.g. "2:00"'),
  target: targetSpecSchema.optional(),
  secondaryTarget: targetSpecSchema.optional().describe('Cycling only: a second simultaneous target'),
  exercise: z.string().max(120).optional().describe('Strength/cardio/HIIT/yoga/pilates/mobility: "CATEGORY/EXERCISE" key or a name like "barbell bench press" (see garmin_search_exercises)'),
  weight: z.union([number.positive(), z.object({ value: number.positive(), unit: z.enum(['kg', 'lb']).default('kg') })]).optional().describe('Load in kg, or {value, unit}'),
  sets: z.number().int().min(2).max(40).optional().describe('Strength shortcut: repeat this exercise N times with restBetweenSets'),
  restBetweenSets: flexible.optional().describe('Rest after each set, e.g. "90s" (with sets)'),
  stroke: z.enum(['any', 'free', 'back', 'breast', 'fly', 'im', 'mixed', 'drill']).optional(),
  drill: z.enum(['kick', 'pull', 'drill']).optional(),
  equipment: z.enum(['fins', 'kickboard', 'paddles', 'pull_buoy', 'snorkel']).optional(),
  notes: z.string().max(500).optional().describe('Shown on the watch for this step'),
});
export type StepSpec = z.infer<typeof stepSpecSchema>;

const repeatFields = {
  kind: z.literal('repeat'),
  times: z.number().int().min(2).max(40).optional().describe('Number of rounds (2-40)'),
  untilTime: flexible.optional().describe('HIIT: repeat until this much time has passed, e.g. "10:00" (AMRAP)'),
  skipLastRest: z.boolean().optional().describe('Skip the final rest/recovery on the last round'),
};
export const innerRepeatSchema = z.object({ ...repeatFields, steps: z.array(stepSpecSchema).min(1).max(40) });
export const repeatSpecSchema = z.object({ ...repeatFields, steps: z.array(z.union([stepSpecSchema, innerRepeatSchema])).min(1).max(40) });
export const itemSpecSchema = z.union([stepSpecSchema, repeatSpecSchema]);
export type ItemSpec = z.infer<typeof itemSpecSchema>;
type RepeatSpec = z.infer<typeof innerRepeatSchema> | z.infer<typeof repeatSpecSchema>;

export const workoutSpecShape = {
  name: z.string().min(1).max(256),
  sport: z.string().min(2).max(40).describe('running, cycling, swimming, strength_training, cardio_training, hiit, yoga, pilates, mobility, rucking, other, or multi_sport'),
  description: z.string().max(2000).optional(),
  poolLength: z.union([number.positive(), z.string().max(10)]).optional().describe('Swimming: pool length, e.g. 25, "25m", "25yd" (omit for an unspecified pool)'),
  steps: z.array(itemSpecSchema).min(1).max(100).optional().describe('Steps in order; use {"kind":"repeat","times":N,"steps":[...]} for intervals'),
  segments: z.array(z.object({ sport: z.string().min(2).max(40), steps: z.array(itemSpecSchema).min(1).max(100) })).min(2).max(25).optional().describe('multi_sport only: one entry per leg'),
};
export const workoutSpecSchema = z.object(workoutSpecShape);
export type WorkoutSpec = z.infer<typeof workoutSpecSchema>;

// ---------------------------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------------------------

export class WorkoutSpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkoutSpecError';
  }
}

export function resolveSport(value: string): Sport {
  const sport = SPORT_ALIASES[value.trim().toLowerCase().replace(/[\s-]+/g, '_')];
  if (!sport) throw new WorkoutSpecError(`Unsupported workout sport "${value}". Use running, cycling, swimming, strength_training, cardio_training, hiit, yoga, pilates, mobility, rucking, other or multi_sport (Garmin has no hiking or e-bike workouts).`);
  return sport;
}

/** "10:00" -> 600, "1:30:00" -> 5400, "90s" -> 90, "10min" -> 600, 45 -> 45 */
export function parseSeconds(value: string | number, label = 'duration'): number {
  if (typeof value === 'number') {
    if (!(value > 0) || value > 86_399) throw new WorkoutSpecError(`${label} must be between 1 second and 24 hours`);
    return Math.round(value);
  }
  const text = value.trim().toLowerCase();
  let seconds: number | undefined;
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (clock) {
    const [, a, b, c] = clock;
    seconds = c === undefined ? Number(a) * 60 + Number(b) : Number(a) * 3600 + Number(b) * 60 + Number(c);
  } else {
    let total = 0;
    let matched = false;
    for (const part of text.matchAll(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?)\b/g)) {
      matched = true;
      const amount = Number(part[1]);
      const unit = part[2] as string;
      total += unit.startsWith('h') ? amount * 3600 : unit.startsWith('m') ? amount * 60 : amount;
    }
    if (matched) seconds = total;
    else if (/^\d+(\.\d+)?$/.test(text)) seconds = Number(text);
  }
  if (seconds === undefined || !(seconds > 0)) throw new WorkoutSpecError(`Could not read ${label} "${value}". Use "10:00", "90s" or a number of seconds.`);
  if (seconds > 86_399) throw new WorkoutSpecError(`${label} must be under 24 hours`);
  return Math.round(seconds);
}

/** "800m" -> 800, "5km" -> 5000, "1mi" -> 1609.344, "100yd" -> 91.44 */
export function parseDistance(value: string | number): { meters: number; unit: 'meter' | 'kilometer' | 'mile' | 'yard' } {
  if (typeof value === 'number') {
    if (!(value > 0) || value > 1_000_000) throw new WorkoutSpecError('distance must be a positive number of metres');
    return { meters: value, unit: value >= 1000 && value % 1000 === 0 ? 'kilometer' : 'meter' };
  }
  const match = /^(\d+(?:\.\d+)?)\s*(m|meters?|metres?|km|kilometers?|kilometres?|mi|miles?|yd|yds|yards?)?$/.exec(value.trim().toLowerCase());
  if (!match) throw new WorkoutSpecError(`Could not read distance "${value}". Use "800m", "5km", "1mi" or "100yd".`);
  const amount = Number(match[1]);
  const unit = match[2] ?? 'm';
  if (unit.startsWith('k')) return { meters: amount * 1000, unit: 'kilometer' };
  if (unit.startsWith('mi')) return { meters: amount * 1609.344, unit: 'mile' };
  if (unit.startsWith('y')) return { meters: amount * 0.9144, unit: 'yard' };
  return { meters: amount, unit: 'meter' };
}

/** Pace "4:30" (per km/mi/100m) -> seconds per that distance. */
function paceSeconds(value: string | number): number {
  if (typeof value === 'number') return value;
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) throw new WorkoutSpecError(`Could not read pace "${value}". Use minutes:seconds like "4:30".`);
  return Number(match[1]) * 60 + Number(match[2]);
}

function paceUnitFrom(value: unknown, fallback: 'km' | 'mi'): 'km' | 'mi' {
  return typeof value === 'string' && /\/\s*mi/i.test(value) ? 'mi' : typeof value === 'string' && /\/\s*km/i.test(value) ? 'km' : fallback;
}

const round = (value: number, digits = 7): number => Math.round(value * 10 ** digits) / 10 ** digits;

// ---------------------------------------------------------------------------------------------
// Sport rules
// ---------------------------------------------------------------------------------------------

type Rule = { kinds: readonly string[]; durations: readonly string[]; restDurations?: readonly string[]; targets: readonly TargetSpec['type'][]; exercise: 'required' | 'optional' | 'none'; weight: boolean; secondary: boolean };
const ENDURANCE_DURATIONS = ['duration', 'distance', 'lapButton', 'calories', 'untilHeartRate'] as const;
const EXERCISE_DURATIONS = ['reps', 'duration', 'calories', 'lapButton', 'untilHeartRate'] as const;
const RULES: Record<Exclude<Sport, 'multi_sport'>, Rule> = {
  running: { kinds: ['warmup', 'interval', 'recovery', 'rest', 'cooldown', 'other', 'walk'], durations: ENDURANCE_DURATIONS, targets: ['pace', 'heart_rate_zone', 'heart_rate', 'power_zone', 'power', 'cadence', 'walk_effort'], exercise: 'none', weight: false, secondary: false },
  cycling: { kinds: ['warmup', 'interval', 'recovery', 'rest', 'cooldown', 'other'], durations: [...ENDURANCE_DURATIONS, 'untilPower'], targets: ['speed', 'cadence', 'heart_rate_zone', 'heart_rate', 'power_zone', 'power', 'power_percent_ftp'], exercise: 'none', weight: false, secondary: true },
  swimming: { kinds: ['warmup', 'swim', 'drill', 'rest', 'cooldown', 'interval', 'recovery'], durations: ['distance', 'duration', 'lapButton'], restDurations: ['lapButton', 'duration', 'sendOff'], targets: ['swim_pace', 'swim_effort', 'css_offset'], exercise: 'none', weight: false, secondary: false },
  strength_training: { kinds: ['warmup', 'interval', 'rest', 'cooldown', 'other', 'recovery'], durations: EXERCISE_DURATIONS, restDurations: ['duration', 'lapButton', 'untilHeartRate'], targets: [], exercise: 'required', weight: true, secondary: false },
  cardio_training: { kinds: ['warmup', 'interval', 'recovery', 'rest', 'cooldown', 'other'], durations: EXERCISE_DURATIONS, restDurations: ['duration', 'lapButton', 'untilHeartRate'], targets: [], exercise: 'required', weight: true, secondary: false },
  hiit: { kinds: ['warmup', 'interval', 'recovery', 'rest', 'cooldown', 'other'], durations: EXERCISE_DURATIONS, restDurations: ['duration', 'lapButton', 'untilHeartRate'], targets: ['heart_rate_zone'], exercise: 'required', weight: true, secondary: false },
  yoga: { kinds: ['warmup', 'interval', 'rest', 'cooldown', 'other', 'recovery'], durations: ['duration', 'calories', 'lapButton', 'untilHeartRate'], restDurations: ['duration', 'lapButton', 'untilHeartRate'], targets: [], exercise: 'required', weight: false, secondary: false },
  pilates: { kinds: ['warmup', 'interval', 'rest', 'cooldown', 'other', 'recovery'], durations: EXERCISE_DURATIONS, restDurations: ['duration', 'lapButton', 'untilHeartRate'], targets: [], exercise: 'required', weight: false, secondary: false },
  mobility: { kinds: ['warmup', 'interval', 'rest', 'cooldown', 'other', 'recovery'], durations: EXERCISE_DURATIONS, restDurations: ['duration', 'lapButton', 'untilHeartRate'], targets: [], exercise: 'required', weight: false, secondary: false },
  rucking: { kinds: ['warmup', 'interval', 'recovery', 'rest', 'cooldown', 'other'], durations: ENDURANCE_DURATIONS, targets: ['pace', 'cadence', 'heart_rate_zone', 'heart_rate', 'power_zone', 'power'], exercise: 'none', weight: true, secondary: false },
  other: { kinds: ['warmup', 'interval', 'recovery', 'rest', 'cooldown', 'other'], durations: ENDURANCE_DURATIONS, targets: ['pace', 'speed', 'cadence', 'heart_rate_zone', 'heart_rate'], exercise: 'none', weight: false, secondary: false },
};

// ---------------------------------------------------------------------------------------------
// Compiler
// ---------------------------------------------------------------------------------------------

export type BuildResult = {
  body: Json;
  warnings: string[];
  exercises: { step: number; input: string; category: string; exerciseName: string; displayName: string }[];
  stepCount: number;
};

type Counter = { order: number; group: number; steps: number };
type Context = { sport: Exclude<Sport, 'multi_sport'>; rule: Rule; poolMeters: number | null; poolUnit: 'meter' | 'yard'; catalog: ExerciseCatalog | null; warnings: string[]; exercises: BuildResult['exercises']; counter: Counter; paceUnit: 'km' | 'mi'; insideTimedRepeat: boolean };

function encodeTarget(target: TargetSpec, context: Context, secondary: boolean): Json {
  const { sport, rule } = context;
  if (!rule.targets.includes(target.type)) {
    throw new WorkoutSpecError(`${target.type} targets are not available for ${sport} workouts. Allowed: ${rule.targets.join(', ') || 'none'}.`);
  }
  const prefix = secondary ? 'secondaryTarget' : 'target';
  const fields = (key: TargetKey, one: number | null, two: number | null, extra: Json = {}): Json => ({
    [secondary ? 'secondaryTargetType' : 'targetType']: targetObject(key),
    [`${prefix}ValueOne`]: one,
    [`${prefix}ValueTwo`]: two,
    ...extra,
  });
  const range = (label: string, low?: number, high?: number): [number, number] => {
    if (low === undefined || high === undefined || !Number.isFinite(low) || !Number.isFinite(high)) throw new WorkoutSpecError(`${label} target needs min and max`);
    return low <= high ? [low, high] : [high, low];
  };
  const num = (value: unknown): number | undefined => (value === undefined ? undefined : Number(value));
  switch (target.type) {
    case 'pace': {
      const unit = target.unit === 'mi' ? 'mi' : target.unit === 'km' ? 'km' : paceUnitFrom(target.min ?? target.max ?? target.value, context.paceUnit);
      let low = target.min;
      let high = target.max;
      if ((low === undefined || high === undefined) && typeof target.value === 'string' && target.value.includes('-')) [low, high] = target.value.split('-').map((part) => part.trim()) as [string, string];
      if (low === undefined || high === undefined) {
        if (target.value === undefined) throw new WorkoutSpecError('pace target needs min and max paces, e.g. {"type":"pace","min":"4:50","max":"4:30","unit":"km"}');
        const center = paceSeconds(target.value);
        low = center + 5;
        high = center - 5;
        context.warnings.push(`Pace ${target.value} was widened to a ±5 s range.`);
      }
      const meters = unit === 'mi' ? 1609.344 : 1000;
      const speeds = [meters / paceSeconds(low), meters / paceSeconds(high)].sort((a, b) => b - a) as [number, number];
      // Garmin stores pace as speed with the faster (larger) value first.
      return fields('pace.zone', round(speeds[0]), round(speeds[1]));
    }
    case 'heart_rate_zone':
      if (!target.zone || target.zone > 5) throw new WorkoutSpecError('heart_rate_zone needs zone 1-5');
      return fields('heart.rate.zone', null, null, { [secondary ? 'secondaryZoneNumber' : 'zoneNumber']: target.zone });
    case 'heart_rate': {
      const [low, high] = range('heart_rate', num(target.min), num(target.max));
      if (low < 30 || high > 250) throw new WorkoutSpecError('heart_rate target must be between 30 and 250 bpm');
      return fields('heart.rate.zone', low, high);
    }
    case 'power_zone':
      if (!target.zone) throw new WorkoutSpecError('power_zone needs zone 1-7');
      return fields('power.zone', null, null, { [secondary ? 'secondaryZoneNumber' : 'zoneNumber']: target.zone });
    case 'power': {
      const [low, high] = range('power', num(target.min), num(target.max));
      if (low < 0 || high > 3000) throw new WorkoutSpecError('power target must be between 0 and 3000 W');
      return fields('power.zone', low, high);
    }
    case 'power_percent_ftp': {
      const [low, high] = range('power_percent_ftp', num(target.min), num(target.max));
      if (low < 1 || high > 300) throw new WorkoutSpecError('power_percent_ftp must be between 1 and 300 (% of FTP)');
      return fields('power.zone', low, high, { [secondary ? 'secondaryTargetValueUnit' : 'targetValueUnit']: { unitKey: 'percent' } });
    }
    case 'cadence': {
      const [low, high] = range('cadence', num(target.min), num(target.max));
      return fields('cadence', low, high);
    }
    case 'speed': {
      const factor = target.unit === 'mph' ? 0.44704 : 1 / 3.6;
      const [low, high] = range('speed', num(target.min), num(target.max));
      return fields('speed.zone', round(low * factor), round(high * factor));
    }
    case 'swim_pace': {
      if (target.value === undefined) throw new WorkoutSpecError('swim_pace needs value, e.g. {"type":"swim_pace","value":"1:45","unit":"100m"}');
      const per = target.unit === '100yd' || (target.unit === undefined && context.poolUnit === 'yard') ? 91.44 : 100;
      return { secondaryTargetType: targetObject('pace.zone'), secondaryTargetValueOne: round(per / paceSeconds(target.value)), secondaryTargetValueTwo: null };
    }
    case 'swim_effort': {
      const effort = SWIM_EFFORT[String(target.value ?? '').toLowerCase().replace(/[\s-]+/g, '_') as keyof typeof SWIM_EFFORT];
      if (!effort) throw new WorkoutSpecError(`swim_effort value must be one of ${Object.keys(SWIM_EFFORT).join(', ')}`);
      return { secondaryTargetType: targetObject('swim.instruction'), secondaryTargetValueOne: effort, secondaryTargetValueTwo: 0 };
    }
    case 'css_offset': {
      const offset = Number(target.value);
      if (!Number.isFinite(offset) || offset < -60 || offset > 60) throw new WorkoutSpecError('css_offset value must be seconds per 100 between -60 and 60');
      return { secondaryTargetType: targetObject('swim.css.offset'), secondaryTargetValueOne: offset, secondaryTargetValueTwo: 0 };
    }
    case 'walk_effort': {
      const effort = WALK_EFFORT[String(target.value ?? '').toLowerCase() as keyof typeof WALK_EFFORT];
      if (!effort) throw new WorkoutSpecError('walk_effort value must be easy, brisk or speed');
      return fields('instruction', effort, 0);
    }
  }
}

function endCondition(step: StepSpec, context: Context, isRest: boolean): Json {
  const allowed = isRest && context.rule.restDurations ? context.rule.restDurations : context.rule.durations;
  const given = (['duration', 'distance', 'reps', 'calories', 'lapButton', 'untilHeartRate', 'untilPower', 'sendOff'] as const).filter((key) => step[key] !== undefined && step[key] !== false);
  if (given.length > 1) throw new WorkoutSpecError(`A step can only have one duration; got ${given.join(' and ')}`);
  const which = given[0];
  if (!which) {
    if (step.kind === 'interval' || step.kind === 'swim') context.warnings.push(`Step ${context.counter.order} has no duration, so it lasts until the lap button is pressed.`);
    return { endCondition: conditionObject('lap.button'), endConditionValue: null };
  }
  if (!allowed.includes(which)) throw new WorkoutSpecError(`${which} is not a valid ${isRest ? 'rest ' : ''}duration for ${context.sport} workouts. Use one of: ${allowed.join(', ')}.`);
  switch (which) {
    case 'duration': {
      const seconds = parseSeconds(step.duration as string | number);
      if (context.insideTimedRepeat && !isRest && context.sport === 'hiit') throw new WorkoutSpecError('HIIT steps inside a time-based repeat cannot have a time duration; use reps or the lap button');
      return context.sport === 'swimming' && isRest
        ? { endCondition: conditionObject('fixed.rest'), endConditionValue: seconds }
        : { endCondition: conditionObject('time'), endConditionValue: seconds };
    }
    case 'distance': {
      const { meters, unit } = parseDistance(step.distance as string | number);
      if (context.sport === 'swimming') {
        const pool = context.poolMeters;
        if (pool && Math.abs(meters / pool - Math.round(meters / pool)) > 0.01) context.warnings.push(`${Math.round(meters)} m is not a multiple of the ${pool} pool length.`);
        return { endCondition: conditionObject('distance'), endConditionValue: round(meters, 4), preferredEndConditionUnit: { unitKey: context.poolUnit } };
      }
      return { endCondition: conditionObject('distance'), endConditionValue: round(meters, 3), preferredEndConditionUnit: { unitKey: unit } };
    }
    case 'reps': return { endCondition: conditionObject('reps'), endConditionValue: step.reps };
    case 'calories': return { endCondition: conditionObject('calories'), endConditionValue: step.calories };
    case 'lapButton': return { endCondition: conditionObject('lap.button'), endConditionValue: null };
    case 'sendOff': return { endCondition: conditionObject('fixed.repetition'), endConditionValue: parseSeconds(step.sendOff as string | number, 'sendOff') };
    case 'untilHeartRate':
    case 'untilPower': {
      const limit = step[which] as { above?: number; below?: number };
      if ((limit.above === undefined) === (limit.below === undefined)) throw new WorkoutSpecError(`${which} needs exactly one of above or below`);
      return { endCondition: conditionObject(which === 'untilPower' ? 'power' : 'heart.rate'), endConditionValue: limit.above ?? limit.below, endConditionCompare: limit.above !== undefined ? 'gt' : 'lt' };
    }
  }
}

async function compileStep(step: StepSpec, context: Context, childStepId: number | null): Promise<Json[]> {
  const { sport, rule } = context;
  if (!rule.kinds.includes(step.kind)) throw new WorkoutSpecError(`"${step.kind}" steps are not available in ${sport} workouts. Use: ${rule.kinds.join(', ')}.`);
  if (step.sets) {
    if (rule.exercise === 'none') throw new WorkoutSpecError('sets is only for strength, cardio, HIIT, yoga, pilates and mobility exercises; use a repeat for other sports');
    const { sets, restBetweenSets, ...single } = step;
    const repeat: RepeatSpec = { kind: 'repeat', times: sets, steps: [single, ...(restBetweenSets !== undefined ? [{ kind: 'rest' as const, duration: restBetweenSets }] : [])] };
    return [await compileRepeat(repeat, context, Boolean(childStepId))];
  }
  context.counter.order += 1;
  context.counter.steps += 1;
  const order = context.counter.order;
  const isRest = step.kind === 'rest' || (sport === 'swimming' && step.kind === 'recovery');
  let stepType: keyof typeof STEP_TYPES;
  if (sport === 'swimming') stepType = step.kind === 'swim' || step.kind === 'interval' ? 'main' : step.kind === 'drill' ? 'interval' : isRest ? 'rest' : step.kind as keyof typeof STEP_TYPES;
  else stepType = step.kind === 'walk' ? 'recovery' : step.kind === 'swim' || step.kind === 'drill' ? 'interval' : step.kind as keyof typeof STEP_TYPES;
  if (sport === 'strength_training' && step.kind === 'recovery') {
    stepType = 'rest';
    context.warnings.push(`Step ${order}: strength workouts have no recovery steps; used rest.`);
  }
  const output: Json = {
    type: 'ExecutableStepDTO',
    stepOrder: order,
    stepType: stepTypeObject(stepType),
    ...(childStepId !== null ? { childStepId } : {}),
    ...(step.notes ? { description: step.notes } : {}),
    ...endCondition(step, context, isRest),
    targetType: targetObject('no.target'),
  };
  if (step.target && !isRest) {
    Object.assign(output, encodeTarget(step.target, context, false));
    if (sport !== 'swimming' && step.target.type === 'walk_effort' && step.kind !== 'walk') throw new WorkoutSpecError('walk_effort targets are only for walk steps');
  }
  if (step.secondaryTarget && !isRest) {
    if (!rule.secondary) throw new WorkoutSpecError(`secondaryTarget is only supported in cycling workouts (for swimming use target; it is stored as the intensity target)`);
    Object.assign(output, encodeTarget(step.secondaryTarget, context, true));
  }
  if (step.kind === 'walk') Object.assign(output, { category: 'RUN', exerciseName: 'WALK' });
  if (step.exercise !== undefined) {
    if (rule.exercise === 'none') throw new WorkoutSpecError(`exercise is not used in ${sport} workouts`);
    if (isRest) throw new WorkoutSpecError('rest steps cannot have an exercise');
    if (!context.catalog) throw new WorkoutSpecError('Exercise catalog unavailable');
    try {
      const resolved = await context.catalog.resolve(step.exercise, catalogForSport(sport));
      Object.assign(output, { category: resolved.category, ...(resolved.exerciseName ? { exerciseName: resolved.exerciseName } : {}) });
      context.exercises.push({ step: order, input: step.exercise, category: resolved.category, exerciseName: resolved.exerciseName, displayName: resolved.displayName });
    } catch (error) {
      if (error instanceof ExerciseCatalogError) {
        const hint = error.suggestions.length ? ` Did you mean: ${error.suggestions.map((entry) => `${entry.category}/${entry.exerciseName} (${entry.displayName})`).join('; ')}?` : ' Search with garmin_search_exercises.';
        throw new WorkoutSpecError(`Step ${order}: ${error.message}${hint}`);
      }
      throw error;
    }
  } else if (rule.exercise === 'required' && stepType === 'interval') {
    throw new WorkoutSpecError(`Step ${order}: ${sport} exercise steps need an exercise (e.g. "BENCH_PRESS/BARBELL_BENCH_PRESS"); find keys with garmin_search_exercises.`);
  }
  if (step.weight !== undefined) {
    if (!rule.weight) throw new WorkoutSpecError(`weight is not used in ${sport} workouts`);
    const weight = typeof step.weight === 'number' ? { value: step.weight, unit: 'kg' as const } : step.weight;
    if (weight.value > (weight.unit === 'kg' ? 453.5 : 999.9)) throw new WorkoutSpecError('weight is above Garmin\'s limit');
    Object.assign(output, { weightValue: Math.round(weight.value * 1000) / 1000, weightUnit: weight.unit === 'kg' ? KG_UNIT : LB_UNIT });
  }
  if (sport === 'swimming' && !isRest) {
    const strokeKey = step.stroke ?? (step.kind === 'drill' ? 'drill' : 'any');
    const strokeId = STROKES[strokeKey as keyof typeof STROKES];
    Object.assign(output, { strokeType: { strokeTypeId: strokeId, strokeTypeKey: STROKE_KEYS[strokeId], displayOrder: strokeId } });
    const drill = step.drill ?? (step.kind === 'drill' ? 'drill' : undefined);
    if (drill) Object.assign(output, { drillType: { drillTypeId: DRILLS[drill], drillTypeKey: drill, displayOrder: DRILLS[drill] } });
    if (step.equipment) Object.assign(output, { equipmentType: { equipmentTypeId: EQUIPMENT[step.equipment], equipmentTypeKey: step.equipment, displayOrder: EQUIPMENT[step.equipment] } });
  } else if (step.stroke || step.drill || step.equipment) {
    if (sport !== 'swimming') throw new WorkoutSpecError('stroke, drill and equipment are swimming-only');
  }
  return [output];
}

async function compileRepeat(repeat: RepeatSpec, context: Context, nested: boolean): Promise<Json> {
  if (repeat.times === undefined && repeat.untilTime === undefined) throw new WorkoutSpecError('A repeat needs "times" (2-40) or, for HIIT, "untilTime"');
  if (repeat.times !== undefined && repeat.untilTime !== undefined) throw new WorkoutSpecError('Use either times or untilTime on a repeat, not both');
  if (repeat.untilTime !== undefined && context.sport !== 'hiit') throw new WorkoutSpecError('untilTime repeats (AMRAP) are only available in HIIT workouts');
  context.counter.order += 1;
  context.counter.group += 1;
  context.counter.steps += 1;
  const order = context.counter.order;
  const group = context.counter.group;
  const timed = repeat.untilTime !== undefined;
  const previous = context.insideTimedRepeat;
  context.insideTimedRepeat = previous || timed;
  const children: Json[] = [];
  for (const child of repeat.steps) {
    if (child.kind === 'repeat') {
      if (nested) throw new WorkoutSpecError('Repeats can be nested at most two levels deep');
      children.push(await compileRepeat(child as RepeatSpec, context, true));
    } else {
      children.push(...await compileStep(child as StepSpec, context, group));
    }
  }
  context.insideTimedRepeat = previous;
  const seconds = timed ? parseSeconds(repeat.untilTime as string | number, 'untilTime') : null;
  return {
    type: 'RepeatGroupDTO',
    stepOrder: order,
    stepType: stepTypeObject('repeat'),
    childStepId: group,
    numberOfIterations: timed ? null : repeat.times,
    endCondition: conditionObject(timed ? 'time' : 'iterations'),
    endConditionValue: timed ? seconds : repeat.times,
    smartRepeat: false,
    ...(repeat.skipLastRest !== undefined ? { skipLastRestStep: repeat.skipLastRest } : {}),
    workoutSteps: children,
  };
}

function parsePool(value: WorkoutSpec['poolLength']): { meters: number | null; length: number | null; unit: 'meter' | 'yard' } {
  if (value === undefined) return { meters: null, length: null, unit: 'meter' };
  const match = typeof value === 'number' ? [String(value), String(value), 'm'] : /^(\d+(?:\.\d+)?)\s*(m|meters?|metres?|yd|yds|yards?)?$/i.exec(value.trim());
  if (!match) throw new WorkoutSpecError('poolLength must look like 25, "25m" or "25yd"');
  const length = Number(match[1]);
  const unit = /^y/i.test(match[2] ?? 'm') ? 'yard' : 'meter';
  if (length < 14 || length > 150) throw new WorkoutSpecError('poolLength must be between 14 and 150');
  return { meters: unit === 'yard' ? length * 0.9144 : length, length, unit };
}

/** Compile a friendly workout spec into Garmin's create/update body. */
export async function buildWorkout(spec: WorkoutSpec, options: { catalog: ExerciseCatalog | null; paceUnit?: 'km' | 'mi' }): Promise<BuildResult> {
  const parsed = workoutSpecSchema.parse(spec);
  const sport = resolveSport(parsed.sport);
  const warnings: string[] = [];
  const exercises: BuildResult['exercises'] = [];
  const counter: Counter = { order: 0, group: 0, steps: 0 };
  const pool = parsePool(parsed.poolLength);
  const legs = sport === 'multi_sport'
    ? (parsed.segments ?? (() => { throw new WorkoutSpecError('multi_sport workouts need "segments" with at least two legs'); })())
    : [{ sport: parsed.sport, steps: parsed.steps ?? parsed.segments?.[0]?.steps ?? (() => { throw new WorkoutSpecError('Add at least one step'); })() }];
  if (sport !== 'multi_sport' && parsed.segments && parsed.segments.length > 1) throw new WorkoutSpecError('Only multi_sport workouts can have several segments');
  const segments: Json[] = [];
  let index = 0;
  for (const leg of legs) {
    index += 1;
    const legSport = resolveSport(leg.sport);
    if (legSport === 'multi_sport') throw new WorkoutSpecError('A multi_sport leg must be a single sport');
    if (sport !== 'multi_sport' && legSport !== sport) throw new WorkoutSpecError('Segment sport must match the workout sport');
    if (legSport !== 'swimming' && parsed.poolLength !== undefined && sport !== 'multi_sport') warnings.push('poolLength is ignored for non-swimming workouts.');
    const context: Context = { sport: legSport, rule: RULES[legSport], poolMeters: pool.meters, poolUnit: pool.unit, catalog: options.catalog, warnings, exercises, counter, paceUnit: options.paceUnit ?? 'km', insideTimedRepeat: false };
    const steps: Json[] = [];
    for (const item of leg.steps) {
      if (item.kind === 'repeat') steps.push(await compileRepeat(item as RepeatSpec, context, false));
      else steps.push(...await compileStep(item as StepSpec, context, null));
    }
    segments.push({
      segmentOrder: index,
      sportType: sportObject(legSport),
      ...(sport === 'multi_sport' && legSport === 'swimming' && pool.length ? { poolLength: pool.length, poolLengthUnit: pool.unit === 'yard' ? YARD_UNIT : METER_UNIT } : {}),
      workoutSteps: steps,
    });
  }
  const limit = sport === 'yoga' ? 250 : sport === 'multi_sport' ? 250 : 100;
  if (counter.steps > limit) throw new WorkoutSpecError(`Garmin workouts are limited to ${limit} steps (this one has ${counter.steps})`);
  const body: Json = {
    workoutName: parsed.name,
    ...(parsed.description ? { description: parsed.description } : {}),
    sportType: sportObject(sport),
    ...(sport === 'hiit' ? { subSportType: 'GENERIC' } : {}),
    ...(sport === 'swimming' ? { poolLength: pool.length, poolLengthUnit: pool.length ? (pool.unit === 'yard' ? YARD_UNIT : METER_UNIT) : null } : {}),
    ...(sport === 'multi_sport' ? { isSessionTransitionEnabled: false } : {}),
    workoutSegments: segments,
  };
  return { body, warnings, exercises, stepCount: counter.steps };
}

// ---------------------------------------------------------------------------------------------
// Readable view of a Garmin workout (also valid input for updates)
// ---------------------------------------------------------------------------------------------

const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {});

function clock(seconds: number): string {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}` : `${minutes}:${String(rest).padStart(2, '0')}`;
}

function distanceText(meters: number, unit: string | undefined): string {
  if (unit === 'kilometer') return `${round(meters / 1000, 3)}km`;
  if (unit === 'mile') return `${round(meters / 1609.344, 3)}mi`;
  if (unit === 'yard') return `${Math.round(meters / 0.9144)}yd`;
  return `${round(meters, 1)}m`;
}

function readTarget(step: Json, secondary: boolean, paceUnit: 'km' | 'mi', sport: string): TargetSpec | undefined {
  const type = record(step[secondary ? 'secondaryTargetType' : 'targetType']);
  const key = String(type.workoutTargetTypeKey ?? '');
  const id = Number(type.workoutTargetTypeId ?? 0);
  const one = step[secondary ? 'secondaryTargetValueOne' : 'targetValueOne'] as number | null | undefined;
  const two = step[secondary ? 'secondaryTargetValueTwo' : 'targetValueTwo'] as number | null | undefined;
  const zone = step[secondary ? 'secondaryZoneNumber' : 'zoneNumber'] as number | null | undefined;
  const unit = record(step[secondary ? 'secondaryTargetValueUnit' : 'targetValueUnit']).unitKey;
  if (!id || id === 1) return undefined;
  if (id === 6 && sport === 'swimming' && typeof one === 'number' && one > 0) return { type: 'swim_pace', value: clock(100 / one), unit: '100m' };
  if (id === 6 && typeof one === 'number' && typeof two === 'number' && one > 0 && two > 0) {
    const meters = paceUnit === 'mi' ? 1609.344 : 1000;
    return { type: 'pace', min: clock(meters / Math.min(one, two)), max: clock(meters / Math.max(one, two)), unit: paceUnit };
  }
  if (id === 4) return zone ? { type: 'heart_rate_zone', zone } : { type: 'heart_rate', ...(one != null ? { min: one } : {}), ...(two != null ? { max: two } : {}) };
  if (id === 2) {
    if (zone) return { type: 'power_zone', zone };
    return { type: unit === 'percent' ? 'power_percent_ftp' : 'power', ...(one != null ? { min: one } : {}), ...(two != null ? { max: two } : {}) };
  }
  if (id === 3) return { type: 'cadence', ...(one != null ? { min: one } : {}), ...(two != null ? { max: two } : {}) };
  if (id === 5 && typeof one === 'number' && typeof two === 'number') return { type: 'speed', min: round(one * 3.6, 1), max: round(two * 3.6, 1), unit: 'kmh' };
  if (id === 17) return { type: 'css_offset', value: one ?? 0 };
  if (id === 18) return { type: 'swim_effort', value: Object.entries(SWIM_EFFORT).find(([, value]) => value === one)?.[0] ?? String(one) };
  if (id === 19) return { type: 'walk_effort', value: Object.entries(WALK_EFFORT).find(([, value]) => value === one)?.[0] ?? String(one) };
  void key;
  return undefined;
}

function readStep(raw: Json, sport: string, paceUnit: 'km' | 'mi'): Json {
  if (raw.type === 'RepeatGroupDTO') {
    const condition = String(record(raw.endCondition).conditionTypeKey ?? 'iterations');
    return {
      kind: 'repeat',
      ...(condition === 'time' ? { untilTime: clock(Number(raw.endConditionValue)) } : { times: Number(raw.numberOfIterations ?? raw.endConditionValue) }),
      ...(raw.skipLastRestStep ? { skipLastRest: true } : {}),
      steps: (Array.isArray(raw.workoutSteps) ? raw.workoutSteps : []).map((child) => readStep(record(child), sport, paceUnit)),
    };
  }
  const typeKey = STEP_KEYS[Number(record(raw.stepType).stepTypeId)] ?? 'other';
  let kind: string = typeKey;
  if (raw.category === 'RUN' && raw.exerciseName === 'WALK' && typeKey === 'recovery') kind = 'walk';
  else if (sport === 'swimming') kind = typeKey === 'main' ? 'swim' : typeKey === 'interval' ? 'drill' : typeKey;
  else if (typeKey === 'main') kind = 'interval';
  const step: Json = { kind };
  const condition = String(record(raw.endCondition).conditionTypeKey ?? '');
  const value = Number(raw.endConditionValue);
  switch (condition) {
    case 'time': case 'fixed.rest': step.duration = clock(value); break;
    case 'distance': step.distance = distanceText(value, String(record(raw.preferredEndConditionUnit).unitKey ?? 'meter')); break;
    case 'reps': step.reps = value; break;
    case 'calories': step.calories = value; break;
    case 'fixed.repetition': step.sendOff = clock(value); break;
    case 'heart.rate': step.untilHeartRate = raw.endConditionCompare === 'lt' ? { below: value } : { above: value }; break;
    case 'power': step.untilPower = raw.endConditionCompare === 'lt' ? { below: value } : { above: value }; break;
    default: step.lapButton = true;
  }
  const target = readTarget(raw, sport === 'swimming', paceUnit, sport) ?? (sport !== 'swimming' ? undefined : readTarget(raw, false, paceUnit, sport));
  if (target) step.target = target;
  if (sport !== 'swimming') {
    const secondary = readTarget(raw, true, paceUnit, sport);
    if (secondary) step.secondaryTarget = secondary;
  }
  if (typeof raw.category === 'string' && raw.category && kind !== 'walk') step.exercise = raw.exerciseName ? `${raw.category}/${raw.exerciseName}` : `${raw.category}/`;
  if (typeof raw.weightValue === 'number' && raw.weightValue > 0) step.weight = { value: raw.weightValue, unit: record(raw.weightUnit).unitKey === 'pound' ? 'lb' : 'kg' };
  const stroke = Number(record(raw.strokeType).strokeTypeId ?? 0);
  if (sport === 'swimming' && stroke) step.stroke = ({ 1: 'any', 2: 'back', 3: 'breast', 4: 'drill', 5: 'fly', 6: 'free', 7: 'im', 8: 'mixed' } as Record<number, string>)[stroke] ?? 'any';
  const drill = String(record(raw.drillType).drillTypeKey ?? '');
  if (drill && drill !== 'null') step.drill = drill;
  const equipment = String(record(raw.equipmentType).equipmentTypeKey ?? '');
  if (equipment && equipment !== 'null') step.equipment = equipment;
  if (typeof raw.description === 'string' && raw.description) step.notes = raw.description;
  return step;
}

/** Convert a Garmin workout into the friendly spec used by garmin_create_workout/update. */
export function describeWorkout(raw: unknown, paceUnit: 'km' | 'mi' = 'km'): Json {
  const workout = record(raw);
  const sport = String(record(workout.sportType).sportTypeKey ?? 'other');
  const segments = (Array.isArray(workout.workoutSegments) ? workout.workoutSegments : []).map(record);
  const poolLength = typeof workout.poolLength === 'number' && workout.poolLength > 0 ? `${workout.poolLength}${record(workout.poolLengthUnit).unitKey === 'yard' ? 'yd' : 'm'}` : undefined;
  const spec: Json = {
    workoutId: workout.workoutId,
    name: workout.workoutName,
    sport,
    ...(typeof workout.description === 'string' && workout.description ? { description: workout.description } : {}),
    ...(poolLength ? { poolLength } : {}),
  };
  if (sport === 'multi_sport') {
    spec.segments = segments.map((segment) => {
      const legSport = String(record(segment.sportType).sportTypeKey ?? 'other');
      return { sport: legSport, steps: (Array.isArray(segment.workoutSteps) ? segment.workoutSteps : []).map((step) => readStep(record(step), legSport, paceUnit)) };
    });
  } else {
    spec.steps = segments.flatMap((segment) => (Array.isArray(segment.workoutSteps) ? segment.workoutSteps : []).map((step) => readStep(record(step), sport, paceUnit)));
  }
  const estimated = Number(workout.estimatedDurationInSecs);
  if (estimated > 1) spec.estimatedDuration = clock(estimated);
  const distance = Number(workout.estimatedDistanceInMeters);
  if (distance > 0) spec.estimatedDistanceKm = round(distance / 1000, 2);
  return spec;
}

/** Compare a stored workout with what was sent; Garmin silently drops some invalid values. */
export function verifyWorkout(sent: Json, stored: unknown): string[] {
  const issues: string[] = [];
  const saved = record(stored);
  if (record(saved.sportType).sportTypeId !== record(sent.sportType).sportTypeId) issues.push(`Garmin stored the sport as ${String(record(saved.sportType).sportTypeKey)} instead of ${String(record(sent.sportType).sportTypeKey)}.`);
  const flatten = (steps: unknown): Json[] => (Array.isArray(steps) ? steps.map(record).flatMap((step) => [step, ...flatten(step.workoutSteps)]) : []);
  const sentSteps = (Array.isArray(sent.workoutSegments) ? sent.workoutSegments : []).flatMap((segment) => flatten(record(segment).workoutSteps));
  const savedSteps = (Array.isArray(saved.workoutSegments) ? saved.workoutSegments : []).flatMap((segment) => flatten(record(segment).workoutSteps));
  if (savedSteps.length && savedSteps.length !== sentSteps.length) issues.push(`Garmin stored ${savedSteps.length} steps but ${sentSteps.length} were sent.`);
  for (const step of sentSteps) {
    if (!step.exerciseName) continue;
    const match = savedSteps.find((candidate) => candidate.stepOrder === step.stepOrder);
    if (match && !match.exerciseName) issues.push(`Step ${String(step.stepOrder)}: Garmin did not accept exercise ${String(step.category)}/${String(step.exerciseName)}.`);
  }
  return issues;
}
