/**
 * Multi-request and body-shaping operations ("composites"). Each entry replaces the
 * single-request dispatch for its catalog ID. Implementations follow the reference
 * library's behaviour (python-garminconnect) so results match the Garmin Connect app.
 *
 * Comments cite python-garminconnect `garminconnect/<file>.py:<line>` (master, 2026-12-02).
 * Every composite documents friendly `arguments` (shown by garmin_describe_operation) and
 * rejects argument names it does not know, so a typo fails loudly instead of being ignored.
 */
import { GarminApiError } from './client.js';
import { parseBody, registerComposites, type CompositeContext, type CompositeSpec } from './operations.js';

type Json = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): Json => (isRecord(value) ? value : {});
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const present = (value: unknown): boolean => value !== undefined && value !== null;
/** Python truthiness for decoded JSON (None, 0, "", [] and {} are falsy). */
const truthy = (value: unknown): boolean => (Array.isArray(value) ? value.length > 0 : isRecord(value) ? Object.keys(value).length > 0 : Boolean(value));
const lookup = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
const byText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

const NUMBER_TEXT = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

function toNumber(value: unknown, name: string): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && NUMBER_TEXT.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a finite number, got: ${show(value)}`);
  return parsed;
}

/** _common.py:165 `_validate_positive_number`. */
function toPositive(value: unknown, name: string): number {
  const parsed = toNumber(value, name);
  if (parsed <= 0) throw new Error(`${name} must be positive, got: ${show(value)}`);
  return parsed;
}

function toInteger(value: unknown, name: string): number {
  const parsed = toNumber(value, name);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must be a whole number, got: ${show(value)}`);
  return parsed;
}

/** _common.py:195 `_validate_positive_integer`; also `_coerce_positive_id` (never truncates 1.9 to 1). */
function toPositiveInteger(value: unknown, name: string): number {
  const parsed = toInteger(value, name);
  if (parsed <= 0) throw new Error(`${name} must be a positive integer, got: ${show(value)}`);
  return parsed;
}

function toBoolean(value: unknown, name: string): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 'false') return value === 'true';
  if (value === 1 || value === 0) return value === 1;
  throw new Error(`${name} must be true or false, got: ${show(value)}`);
}

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
  const match = allowed.find((option) => option === value);
  if (match === undefined) throw new Error(`${name} must be one of ${allowed.join(', ')}, got: ${show(value)}`);
  return match;
}

/** _common.py:248 `_validate_sport_key`: upper-case letters and underscores (dashes accepted as underscores). */
function toKey(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be a non-empty string`);
  const normalized = value.trim().toUpperCase().replaceAll('-', '_');
  if (!/^[A-Z_]+$/.test(normalized)) throw new Error(`${name} must contain only letters and underscores, got: ${show(value)}`);
  return normalized;
}

const UUID = /^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/;

/** _common.py:258 `_validate_uuid`. */
function toUuid(value: unknown, name: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!UUID.test(text)) throw new Error(`${name} must be a gear UUID, got: ${show(value)}`);
  return text;
}

/** Python's round(): nearest integer, ties to even. */
function pyRound(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction !== 0.5) return fraction < 0.5 ? floor : floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

function parseJsonObject(text: string, name: string): Json {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error(`${name} is not valid JSON`); }
  if (!isRecord(parsed)) throw new Error(`${name} must be a JSON object`);
  return parsed;
}

// ---------------------------------------------------------------------------
// Dates and times (Python datetime/zoneinfo semantics)
// ---------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function toDate(value: unknown, name: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!DATE.test(text)) throw new Error(`${name} must be a date in YYYY-MM-DD format, got: ${show(value)}`);
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) throw new Error(`${name} is not a valid calendar date: ${text}`);
  return text;
}

function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

const daysBetween = (start: string, end: string): number => Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);

/** Inclusive [start, end] chunks of at most `size` days (health.py:98 and :445 use 28). */
function dateChunks(start: string, end: string, size: number): Array<[string, string]> {
  const chunks: Array<[string, string]> = [];
  for (let current = start; current <= end;) {
    const limit = addDays(current, size - 1);
    const chunkEnd = limit < end ? limit : end;
    chunks.push([current, chunkEnd]);
    current = addDays(chunkEnd, 1);
  }
  return chunks;
}

type Wall = { year: number; month: number; day: number; hour: number; minute: number; second: number; millisecond: number };
type Clock = Pick<Wall, 'hour' | 'minute' | 'second' | 'millisecond'>;
type Moment = { local: Wall; utcMs: number };

const MIDNIGHT: Clock = { hour: 0, minute: 0, second: 0, millisecond: 0 };
const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
const wallDate = (wall: Wall): string => `${pad(wall.year, 4)}-${pad(wall.month)}-${pad(wall.day)}`;
/** _common.py:271 `_fmt_ts`: wall-clock time, millisecond precision, no offset. */
const formatWall = (wall: Wall): string => `${wallDate(wall)}T${pad(wall.hour)}:${pad(wall.minute)}:${pad(wall.second)}.${pad(wall.millisecond, 3)}`;
const formatUtc = (utcMs: number): string => new Date(utcMs).toISOString().slice(0, 23);
const wallAsUtc = (wall: Wall): number => Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second, wall.millisecond);
const splitDate = (date: string): Pick<Wall, 'year' | 'month' | 'day'> => ({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) });

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function wallAt(utcMs: number, timeZone: string): Wall {
  let formatter = zoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    zoneFormatters.set(timeZone, formatter);
  }
  const parts: Partial<Record<string, number>> = {};
  for (const part of formatter.formatToParts(new Date(utcMs))) parts[part.type] = Number(part.value);
  return {
    year: parts.year ?? 1970, month: parts.month ?? 1, day: parts.day ?? 1, hour: (parts.hour ?? 0) % 24,
    minute: parts.minute ?? 0, second: parts.second ?? 0, millisecond: ((utcMs % 1000) + 1000) % 1000,
  };
}

function offsetAt(utcMs: number, timeZone: string): number {
  const whole = Math.floor(utcMs / 1000) * 1000;
  return wallAsUtc({ ...wallAt(whole, timeZone), millisecond: 0 }) - whole;
}

/**
 * Python `naive.replace(tzinfo=ZoneInfo(zone))` (fold=0): a repeated wall time uses its first
 * occurrence and a skipped one uses the offset in force before the transition.
 */
function zonedToUtc(wall: Wall, timeZone: string): number {
  const local = wallAsUtc(wall);
  const before = offsetAt(local - 86_400_000, timeZone);
  const after = offsetAt(local + 86_400_000, timeZone);
  for (const offset of before === after ? [before] : [before, after]) {
    if (offsetAt(local - offset, timeZone) === offset) return local - offset;
  }
  return local - before;
}

function makeClock(hour: number, minute: number, second: number, fraction: string | undefined, name: string): Clock {
  if (hour > 23 || minute > 59 || second > 59) throw new Error(`${name} has an invalid time of day`);
  return { hour, minute, second, millisecond: fraction ? Number(fraction.padEnd(3, '0').slice(0, 3)) : 0 };
}

const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?$/;

function parseClock(value: unknown, name: string): Clock {
  const match = CLOCK.exec(typeof value === 'string' ? value.trim() : '');
  if (!match) throw new Error(`${name} must be a time like 07:30 or 07:30:15, got: ${show(value)}`);
  return makeClock(Number(match[1]), Number(match[2]), Number(match[3] ?? 0), match[4], name);
}

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
type ParsedDateTime = { wall: Wall; offsetMinutes: number | null };

/** Python `datetime.fromisoformat` for the forms people use: a date, or a date-time with an optional offset. */
function parseDateTime(value: unknown, name: string): ParsedDateTime {
  const text = typeof value === 'string' ? value.trim() : '';
  const match = DATE_TIME.exec(text);
  if (!match) throw new Error(`${name} must be an ISO date-time such as 2026-11-23T07:30:00, got: ${show(value)}`);
  const clock = match[2] === undefined ? MIDNIGHT : makeClock(Number(match[2]), Number(match[3]), Number(match[4] ?? 0), match[5], name);
  const wall: Wall = { ...splitDate(toDate(match[1], name)), ...clock };
  const zone = match[6];
  if (zone === undefined) return { wall, offsetMinutes: null };
  if (zone.toUpperCase() === 'Z') return { wall, offsetMinutes: 0 };
  const digits = zone.slice(1).replace(':', '');
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2) || '0');
  if (hours > 23 || minutes > 59) throw new Error(`${name} has an invalid UTC offset: ${zone}`);
  return { wall, offsetMinutes: (zone.startsWith('-') ? -1 : 1) * (hours * 60 + minutes) };
}

/** base.py:821 `_localize`: a naive value is wall-clock time in the user's zone; an explicit offset is kept. */
function momentOf(parsed: ParsedDateTime, timeZone: string): Moment {
  const utcMs = parsed.offsetMinutes === null ? zonedToUtc(parsed.wall, timeZone) : wallAsUtc(parsed.wall) - parsed.offsetMinutes * 60_000;
  return { local: parsed.wall, utcMs };
}

const nowMoment = (timeZone: string): Moment => {
  const utcMs = Date.now();
  return { local: wallAt(utcMs, timeZone), utcMs };
};

function checkTimeZone(value: string, name: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
  } catch {
    throw new Error(`${name} must be an IANA timezone such as Europe/Paris, got: ${show(value)}`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Friendly argument handling
// ---------------------------------------------------------------------------

class Args {
  private readonly values = new Map<string, unknown>();
  /** Keys outside the documented arguments; only collected by open composites. */
  readonly rest: Json = {};

  constructor(private readonly operation: string, raw: Json, accepted: Readonly<Record<string, string>>, aliases: Readonly<Record<string, string>>, open: boolean) {
    for (const [key, value] of Object.entries(raw)) {
      const name = lookup(aliases, key) ?? key;
      if (!Object.hasOwn(accepted, name)) {
        if (open) { this.rest[key] = value; continue; }
        const names = Object.keys(accepted);
        throw new Error(`Unknown argument "${key}" for ${operation}. ${names.length ? `Accepted: ${names.join(', ')}.` : 'It takes no arguments.'}`);
      }
      if (value === undefined) continue;
      if (this.values.has(name) && JSON.stringify(this.values.get(name)) !== JSON.stringify(value)) {
        throw new Error(`"${key}" and "${name}" are the same argument for ${operation}; pass it once`);
      }
      this.values.set(name, value);
    }
  }

  /** True when the caller passed the argument, even as null. */
  supplied(name: string): boolean {
    return this.values.has(name);
  }

  /** The raw value; null counts as omitted. */
  value(name: string): unknown {
    const value = this.values.get(name);
    return value === null ? undefined : value;
  }

  private absent(name: string, required: boolean): undefined {
    if (required) throw new Error(`Missing required argument "${name}" for ${this.operation}`);
    return undefined;
  }

  string(name: string, required: true): string;
  string(name: string, required?: boolean): string | undefined;
  string(name: string, required = false): string | undefined {
    const value = this.value(name);
    if (value === undefined) return this.absent(name, required);
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${name} must be a string, got: ${show(value)}`);
    return String(value);
  }

  /** A string that is not blank; returned unchanged, as Python sends it. */
  text(name: string, required: true): string;
  text(name: string, required?: boolean): string | undefined;
  text(name: string, required = false): string | undefined {
    const value = required ? this.string(name, true) : this.string(name);
    if (value !== undefined && !value.trim()) throw new Error(`${name} must be a non-empty string`);
    return value;
  }

  date(name: string, required: true): string;
  date(name: string, required?: boolean): string | undefined;
  date(name: string, required = false): string | undefined {
    const value = this.value(name);
    return value === undefined ? this.absent(name, required) : toDate(value, name);
  }

  number(name: string, required: true): number;
  number(name: string, required?: boolean): number | undefined;
  number(name: string, required = false): number | undefined {
    const value = this.value(name);
    return value === undefined ? this.absent(name, required) : toNumber(value, name);
  }

  /** A positive whole-number identifier (_common.py:204 `_coerce_positive_id`). */
  id(name: string, required: true): number;
  id(name: string, required?: boolean): number | undefined;
  id(name: string, required = false): number | undefined {
    const value = this.value(name);
    return value === undefined ? this.absent(name, required) : toPositiveInteger(value, name);
  }

  boolean(name: string): boolean | undefined {
    const value = this.value(name);
    return value === undefined ? undefined : toBoolean(value, name);
  }

  /** An object, or a JSON string holding one. */
  object(name: string): Json | undefined {
    const value = this.value(name);
    if (value === undefined) return undefined;
    if (typeof value === 'string') return parseJsonObject(value, name);
    if (!isRecord(value)) throw new Error(`${name} must be an object, got: ${show(value)}`);
    return value;
  }

  /** A list of strings; a single string (or comma-separated string) is accepted too. */
  strings(name: string): string[] | undefined {
    const value = this.value(name);
    if (value === undefined) return undefined;
    const list: unknown = typeof value === 'string' ? value.split(',').map((item) => item.trim()).filter(Boolean) : value;
    if (!Array.isArray(list) || list.some((item) => typeof item !== 'string' || !item.trim())) throw new Error(`${name} must be a list of non-empty strings, got: ${show(value)}`);
    return list as string[];
  }
}

type Definition = {
  /** Argument name → "type, required/optional, meaning, units" for AI agents. */
  arguments: Record<string, string>;
  /** Extra accepted names (alias → documented argument). */
  aliases?: Record<string, string>;
  /** Collect undocumented keys in `args.rest` (free-form Garmin objects) instead of rejecting them. */
  open?: boolean;
  /** Allow a non-object request body (a JSON string, a plain-text name). */
  rawBody?: boolean;
  example?: Json;
  notes?: string;
  run: (context: CompositeContext, args: Args) => Promise<unknown>;
};

function define(definition: Definition): CompositeSpec {
  const aliases = definition.aliases ?? {};
  const documented: Record<string, string> = { ...definition.arguments };
  const byTarget = new Map<string, string[]>();
  for (const [alias, target] of Object.entries(aliases)) byTarget.set(target, [...(byTarget.get(target) ?? []), alias]);
  for (const [target, names] of byTarget) {
    const text = lookup(documented, target);
    if (text === undefined) throw new Error(`Alias for undocumented argument ${target}`);
    documented[target] = `${text} Also accepted as: ${names.join(', ')}.`;
  }
  return {
    arguments: documented,
    ...(definition.example ? { example: definition.example } : {}),
    ...(definition.notes ? { notes: definition.notes } : {}),
    handler: async (context) => {
      const { body, query, params, pathParams } = context.input;
      let bodyArgs = asRecord(body);
      if (body !== undefined && body !== null && !isRecord(body) && !definition.rawBody) {
        // A JSON object sent as a string is accepted; anything else is not a set of named arguments.
        let parsed: unknown;
        try { parsed = typeof body === 'string' ? JSON.parse(body) : undefined; } catch { parsed = undefined; }
        if (!isRecord(parsed)) {
          throw new Error(`${context.definition.id} takes named arguments, not a raw ${Array.isArray(body) ? 'list' : 'value'} body. Accepted: ${Object.keys(definition.arguments).join(', ') || 'none'}.`);
        }
        bodyArgs = parsed;
      }
      // Unlike context.args, explicit params win over body keys: a full Garmin object in the body
      // (e.g. a workout carrying a stale workoutId) must not retarget the request, as in Python.
      const raw = { ...bodyArgs, ...asRecord(query), ...asRecord(params), ...asRecord(pathParams) };
      return definition.run(context, new Args(context.definition.id, raw, definition.arguments, aliases, definition.open ?? false));
    },
  };
}

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

const PAGE_SIZE = 20;
const MAX_PAGES = 50;
const MOMENT_ARGUMENTS = {
  date: 'string YYYY-MM-DD, optional. Local date in your Garmin timezone (default today).',
  time: 'string HH:mm or HH:mm:ss, optional. Local time (default: now when date is omitted, 00:00 when only date is given).',
  timestamp: 'string, optional. Instead of date/time: an ISO local date-time such as 2026-11-23T07:30:00 (your Garmin timezone); an explicit offset such as +02:00 or Z is honoured.',
} as const;

/** `self._localize(datetime.fromisoformat(timestamp)) if timestamp else self.now()`, plus date/time arguments. */
async function momentFrom(context: CompositeContext, args: Args): Promise<Moment> {
  const timeZone = await context.timeZone();
  const timestamp = args.string('timestamp');
  const date = args.date('date');
  const time = args.string('time');
  if (timestamp) {
    if (date !== undefined || time !== undefined) throw new Error('Pass either timestamp or date/time, not both');
    return momentOf(parseDateTime(timestamp, 'timestamp'), timeZone);
  }
  if (date === undefined && !time) return nowMoment(timeZone);
  const wall: Wall = { ...splitDate(date ?? wallDate(wallAt(Date.now(), timeZone))), ...(time ? parseClock(time, 'time') : MIDNIGHT) };
  return { local: wall, utcMs: zonedToUtc(wall, timeZone) };
}

/** Python's `self.profile_id` (base.py:701): the social-profile id when it is an integer; omitted otherwise. */
async function profileIdOf(context: CompositeContext): Promise<number | undefined> {
  try {
    const id = (await context.client.profile()).profileId;
    const parsed = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
    return typeof parsed === 'number' && Number.isSafeInteger(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const WEIGHT_UNITS: Readonly<Record<string, 'kg' | 'lbs'>> = { kg: 'kg', kgs: 'kg', kilogram: 'kg', kilograms: 'kg', lb: 'lbs', lbs: 'lbs', pound: 'lbs', pounds: 'lbs' };

/** _common.py:52 VALID_WEIGHT_UNITS = {"kg", "lbs"}. */
function weightUnit(value: string | undefined): 'kg' | 'lbs' {
  if (value === undefined) return 'kg';
  const unit = lookup(WEIGHT_UNITS, value.trim().toLowerCase());
  if (!unit) throw new Error(`unit must be "kg" or "lbs", got: ${show(value)}`);
  return unit;
}

function dateRange(args: Args): [string, string] {
  const start = args.date('start', true);
  const end = args.date('end', true);
  if (start > end) throw new Error('start date cannot be after end date');
  return [start, end];
}

const RANGE_ARGUMENTS = {
  start: 'string YYYY-MM-DD, required. First day (inclusive).',
  end: 'string YYYY-MM-DD, required. Last day (inclusive).',
} as const;
const RANGE_ALIASES = { startDate: 'start', endDate: 'end', fromDate: 'start', untilDate: 'end' } as const;

function fillPath(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{([A-Za-z][A-Za-z0-9_-]*)\}/g, (_match, name: string) => {
    const value = lookup(values, name);
    if (value === undefined) throw new Error(`Missing path value ${name}`);
    return encodeURIComponent(String(value));
  });
}

/** A writing request sent directly, bypassing the runtime's own body shaping for this operation. */
async function sendJson(context: CompositeContext, method: 'PUT' | 'POST', path: string, body: unknown): Promise<unknown> {
  return parseBody(await context.client.request({ method, path, body }));
}

// gear.py:37 `_gear_distance_meters` / :51 `_gear_duration_seconds` / :65 `_gear_activity_types`.
function gearMeters(km: unknown, name: string): number {
  const meters = pyRound(toPositive(km, name) * 1000);
  if (meters < 1) throw new Error(`${name} must be at least 0.001 (1 meter); smaller values round to 0, which means "no threshold"`);
  return meters;
}

function gearSeconds(minutes: unknown, name: string): number {
  const seconds = pyRound(toPositive(minutes, name) * 60);
  if (seconds < 1) throw new Error(`${name} must be at least 1/60 (1 second); smaller values round to 0, which means "no threshold"`);
  return seconds;
}

const gearActivityTypes = (keys: readonly string[]): Json[] => keys.map((activityTypeKey) => ({ activityTypeKey, defaultGear: true, preferredGear: false }));

const GEAR_ARGUMENTS = {
  gearType: 'string. Gear category such as SHOES or BIKE (case-insensitive; see get_gear_types).',
  brand: 'string. Brand/make, e.g. "Hoka".',
  model: 'string. Model, e.g. "Clifton 9".',
  name: 'string. Nickname shown in Garmin Connect.',
  firstUseDate: 'string YYYY-MM-DD. Date the gear was first used.',
  usageType: 'string. How usage is tracked: DISTANCE or TIME (case-insensitive).',
  maxUsageDistanceKm: 'number, optional. Retirement-reminder threshold in kilometres (stored as whole metres).',
  maxUsageDurationMinutes: 'number, optional. Retirement-reminder threshold in minutes (stored as whole seconds).',
  notes: 'string, optional. Free-text notes.',
  activityTypeKeys: 'string list, optional. Lowercase activity type keys this gear is the default for, e.g. ["running", "trail_running"].',
} as const;

// ---------------------------------------------------------------------------
// FIT encoding for body-composition uploads (fit.py)
// ---------------------------------------------------------------------------

type FitType = { readonly size: number; readonly base: number; readonly invalid: number };
const FIT_ENUM: FitType = { size: 1, base: 0x00, invalid: 0xff };
const FIT_UINT8: FitType = { size: 1, base: 0x02, invalid: 0xff };
const FIT_UINT16: FitType = { size: 2, base: 0x84, invalid: 0xffff };
const FIT_UINT32: FitType = { size: 4, base: 0x86, invalid: 0xffffffff };
const FIT_UINT32Z: FitType = { size: 4, base: 0x8c, invalid: 0 };
/** FIT timestamps count seconds from 1989-12-31T00:00:00Z (Unix 631065600). */
const FIT_EPOCH_SECONDS = 631_065_600;
const FIT_CRC_TABLE: readonly number[] = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];

/** [field number, base type, value (null = invalid marker), scale, argument name for errors]. */
type FitField = readonly [number, FitType, number | null | undefined, number | null, string?];

/** fit.py:8 `_calcCRC`: the FIT SDK CRC-16 (nibble table), run over header and records. */
export function fitCrc(bytes: Uint8Array, initial = 0): number {
  let crc = initial;
  for (const byte of bytes) {
    let tmp = FIT_CRC_TABLE[crc & 0xf] ?? 0;
    crc = ((crc >> 4) & 0x0fff) ^ tmp ^ (FIT_CRC_TABLE[byte & 0xf] ?? 0);
    tmp = FIT_CRC_TABLE[crc & 0xf] ?? 0;
    crc = ((crc >> 4) & 0x0fff) ^ tmp ^ (FIT_CRC_TABLE[(byte >> 4) & 0xf] ?? 0);
  }
  return crc;
}

/** fit.py:409 `timestamp`: whole seconds since the FIT epoch (int() truncation). */
const fitTimestamp = (utcMs: number): number => Math.trunc(utcMs / 1000 - FIT_EPOCH_SECONDS);

/**
 * fit.py:240 `_build_content_block` + FitBaseType.pack: None becomes the type's invalid marker,
 * otherwise value * scale is truncated by int(). Scaled values are first rounded to 1e-6 so binary
 * representation error (18.4 * 100 = 1839.9999...) cannot lose a hundredth as it does in Python.
 */
function fitValue(type: FitType, value: number | null | undefined, scale: number | null, label: string): number {
  if (value === null || value === undefined) return type.invalid;
  const scaled = scale === null ? value : value * scale;
  const encoded = Math.trunc(Math.round(scaled * 1e6) / 1e6);
  const max = 2 ** (8 * type.size) - 1;
  if (!Number.isFinite(encoded) || encoded < 0 || encoded > max || (type.invalid === max && encoded === max)) {
    throw new Error(`${label} is outside the range the FIT format can store${scale ? ` (0 to ${(max - 1) / scale})` : ''}`);
  }
  return encoded;
}

class FitWriter {
  private readonly bytes: number[] = [];

  /** Definition message (fit.py record_header(definition=True) + pack("BBHB", 0, 0, global, n) + field defs), then the data record. */
  message(local: number, global: number, fields: readonly FitField[]): void {
    this.bytes.push(0x40 | local, 0, 0, global & 0xff, (global >> 8) & 0xff, fields.length);
    for (const [number, type] of fields) this.bytes.push(number, type.size, type.base);
    this.bytes.push(local);
    for (const [number, type, value, scale, label] of fields) {
      const encoded = fitValue(type, value, scale, label ?? `FIT field ${number}`);
      for (let index = 0; index < type.size; index += 1) this.bytes.push((encoded >>> (8 * index)) & 0xff);
    }
  }

  /** fit.py:391 `finish`: 12-byte header (protocol 16, profile 108, data size, ".FIT"), records, CRC little-endian. */
  finish(): Uint8Array<ArrayBuffer> {
    const size = this.bytes.length;
    const file = new Uint8Array(12 + size + 2);
    file.set([12, 16, 108, 0, size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, (size >>> 24) & 0xff, 0x2e, 0x46, 0x49, 0x54]);
    file.set(this.bytes, 12);
    const crc = fitCrc(file.subarray(0, 12 + size));
    file[12 + size] = crc & 0xff;
    file[13 + size] = (crc >> 8) & 0xff;
    return file;
  }
}

export type BodyCompositionValues = {
  /** Kilograms. */
  weight: number;
  percentFat?: number;
  percentHydration?: number;
  visceralFatMass?: number;
  boneMass?: number;
  muscleMass?: number;
  basalMet?: number;
  activeMet?: number;
  physiqueRating?: number;
  metabolicAge?: number;
  visceralFatRating?: number;
  bmi?: number;
};

/** fit.py:465 FitEncoderWeight as used by body.py:57: file_id, file_creator, device_info, weight_scale. */
export function encodeBodyCompositionFit(values: BodyCompositionValues, measuredAtMs: number, createdAtMs: number): Uint8Array<ArrayBuffer> {
  const fit = new FitWriter();
  // fit.py:254 write_file_info(): serial, time_created (now), manufacturer, product, number, type 9 (weight).
  fit.message(0, 0, [
    [3, FIT_UINT32Z, null, null], [4, FIT_UINT32, fitTimestamp(createdAtMs), null], [1, FIT_UINT16, null, null],
    [2, FIT_UINT16, null, null], [5, FIT_UINT16, null, null], [0, FIT_ENUM, 9, null],
  ]);
  // fit.py:297 write_file_creator(): software and hardware version left invalid.
  fit.message(1, 49, [[0, FIT_UINT16, null, null], [1, FIT_UINT8, null, null]]);
  // fit.py:328 write_device_info(dt): only the timestamp is set; field 8 is undocumented.
  fit.message(2, 23, [
    [253, FIT_UINT32, fitTimestamp(measuredAtMs), 1], [3, FIT_UINT32Z, null, 1], [7, FIT_UINT32, null, 1], [8, FIT_UINT32, null, null],
    [2, FIT_UINT16, null, 1], [4, FIT_UINT16, null, 1], [5, FIT_UINT16, null, 100], [10, FIT_UINT16, null, 256],
    [0, FIT_UINT8, null, 1], [1, FIT_UINT8, null, 1], [6, FIT_UINT8, null, 1], [11, FIT_UINT8, null, null],
  ]);
  // fit.py:472 write_weight_scale(dt, ...): masses and percentages x100, metabolic rates x4, BMI x10.
  fit.message(3, 30, [
    [253, FIT_UINT32, fitTimestamp(measuredAtMs), 1],
    [0, FIT_UINT16, values.weight, 100, 'weight'],
    [1, FIT_UINT16, values.percentFat, 100, 'percentFat'],
    [2, FIT_UINT16, values.percentHydration, 100, 'percentHydration'],
    [3, FIT_UINT16, values.visceralFatMass, 100, 'visceralFatMass'],
    [4, FIT_UINT16, values.boneMass, 100, 'boneMass'],
    [5, FIT_UINT16, values.muscleMass, 100, 'muscleMass'],
    [7, FIT_UINT16, values.basalMet, 4, 'basalMet'],
    [9, FIT_UINT16, values.activeMet, 4, 'activeMet'],
    [8, FIT_UINT8, values.physiqueRating, 1, 'physiqueRating'],
    [10, FIT_UINT8, values.metabolicAge, 1, 'metabolicAge'],
    [11, FIT_UINT8, values.visceralFatRating, 1, 'visceralFatRating'],
    [13, FIT_UINT16, values.bmi, 10, 'bmi'],
  ]);
  return fit.finish();
}

// ---------------------------------------------------------------------------
// Domain helpers
// ---------------------------------------------------------------------------

/** achievements.py:79 `is_badge_in_progress`. */
function badgeInProgress(value: unknown): boolean {
  const badge = asRecord(value);
  const progress = badge.badgeProgressValue;
  if (!progress) return false;
  if (progress === badge.badgeTargetValue) {
    if (!present(badge.badgeLimitCount)) return false;
    return Number(badge.badgeEarnedNumber ?? 0) < Number(badge.badgeLimitCount);
  }
  return true;
}

const JETLAG_FLIGHT_KEYS = ['originLocation', 'originTimezone', 'originTimestamp', 'destinationLocation', 'destinationTimezone', 'destinationTimestamp'] as const;

/** _common.py:373 `_validate_jetlag_flights`. */
function jetlagFlights(raw: unknown): Json[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('flights must be a non-empty list');
  return raw.map((flight, index) => {
    const name = `flights[${index}]`;
    if (!isRecord(flight)) throw new Error(`${name} must be an object`);
    const missing = JETLAG_FLIGHT_KEYS.filter((key) => !flight[key]);
    if (missing.length) throw new Error(`${name} is missing ${missing.join(', ')}`);
    for (const side of ['origin', 'destination'] as const) {
      const offset = flight[`${side}Timezone`];
      const match = typeof offset === 'string' ? /^([+-])(\d{2}):([0-5]\d)$/.exec(offset) : null;
      const minutes = match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : null;
      if (minutes === null || minutes < -720 || minutes > 840) {
        throw new Error(`${name}.${side}Timezone must be a UTC offset between '-12:00' and '+14:00', such as '-07:00', got: ${show(offset)}`);
      }
      const stamp = flight[`${side}Timestamp`];
      if (typeof stamp !== 'string' || !stamp.includes('T')) {
        throw new Error(`invalid ${name}.${side}Timestamp: must hold a date and a time such as '2026-10-04T15:20:00', got: ${show(stamp)}`);
      }
      let parsed: ParsedDateTime;
      try { parsed = parseDateTime(stamp, `${name}.${side}Timestamp`); } catch (error) { throw new Error(`invalid ${(error as Error).message}`); }
      if (parsed.offsetMinutes !== null) throw new Error(`${name}.${side}Timestamp must be local time without an offset`);
    }
    return { ...flight };
  });
}

async function jetlagTrip(context: CompositeContext, args: Args): Promise<Json> {
  const startDate = args.date('startDate', true);
  const endDate = args.date('endDate', true);
  if (startDate > endDate) throw new Error('start date cannot be after end date');
  const trip: Json = { startDate, endDate, flights: jetlagFlights(args.value('flights')) };
  const userId = await profileIdOf(context);
  if (userId !== undefined) trip.userId = userId;
  return trip;
}

const JETLAG_ARGUMENTS = {
  startDate: 'string YYYY-MM-DD, required. First day of the trip.',
  endDate: 'string YYYY-MM-DD, required. Last day of the trip.',
  flights: 'list, required. One object per flight leg: { originLocation (free text), originTimezone (UTC offset at origin on that date, e.g. "-07:00"), originTimestamp (local departure, e.g. "2026-10-04T15:20:00", no offset), destinationLocation, destinationTimezone, destinationTimestamp (local arrival) }. A connection is two legs.',
} as const;

const MENSTRUAL_SYMPTOMS = ['ACNE', 'BACKACHE', 'BLOATING', 'BODY_ACHES', 'CONSTIPATION', 'CRAMPS', 'CRAVINGS', 'DIARRHEA', 'DIZZINESS', 'FATIGUE', 'HEADACHE', 'INSOMNIA', 'NAUSEA', 'TENDER_BREASTS'] as const;
const MENSTRUAL_MOODS = ['ENERGETIC', 'EMOTIONAL', 'FINE', 'FRUSTRATED', 'HAPPY', 'IRRITABLE', 'MOOD_SWINGS', 'MOTIVATED', 'OVERWHELMED', 'SAD'] as const;
const MENSTRUAL_DISCHARGE = ['CREAMY', 'EGG_WHITE', 'NO_DISCHARGE', 'SPOTTING', 'STICKY', 'UNUSUAL'] as const;
const MENSTRUAL_FLOW = ['LIGHT', 'MEDIUM', 'HEAVY'] as const;
const MENSTRUAL_SEX_DRIVE = ['AVERAGE', 'HIGH', 'LOW'] as const;
const MENSTRUAL_SEXUAL_ACTIVITY = ['PROTECTED', 'UNPROTECTED'] as const;

/** _common.py:287 `_validate_menstrual_enum`. */
const menstrualEnum = (value: string, allowed: readonly string[], name: string): string => oneOf(value.trim().toUpperCase(), allowed, name);

/** _common.py:312 `_validate_menstrual_enum_list`: validated, upper-cased, de-duplicated in order. */
function menstrualList(values: string[] | undefined, allowed: readonly string[], name: string): string[] | undefined {
  if (values === undefined) return undefined;
  return [...new Set(values.map((value, index) => menstrualEnum(value, allowed, `${name}[${index}]`)))];
}

/** _common.py:333 `_validate_date_group_list`: non-empty groups of consecutive days. */
function periodGroups(raw: unknown, name: string): string[][] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error(`${name} must be a non-empty list of date lists`);
  return raw.map((group, index) => {
    if (!Array.isArray(group) || group.length === 0) throw new Error(`${name}[${index}] must be a non-empty list of dates`);
    const days = group.map((day, dayIndex) => toDate(day, `${name}[${index}][${dayIndex}]`));
    days.forEach((day, dayIndex) => {
      const previous = days[dayIndex - 1];
      if (previous !== undefined && addDays(previous, 1) !== day) throw new Error(`${name}[${index}] must be consecutive calendar dates`);
    });
    return days;
  });
}

const PERIOD_ARGUMENTS = {
  periodStartDate: 'string YYYY-MM-DD, required. First day of the period.',
  periodLength: 'integer, required. Period length in days.',
  cycleLength: 'integer, required. Cycle length in days.',
} as const;

const WORKOUT_SPORTS: Readonly<Record<string, Json>> = {
  upload_running_workout: { sportTypeId: 1, sportTypeKey: 'running', displayOrder: 1 },
  upload_cycling_workout: { sportTypeId: 2, sportTypeKey: 'cycling', displayOrder: 2 },
  upload_swimming_workout: { sportTypeId: 4, sportTypeKey: 'swimming', displayOrder: 3 },
  upload_strength_workout: { sportTypeId: 5, sportTypeKey: 'strength_training', displayOrder: 5 },
};

const withoutNulls = (value: Json): Json => Object.fromEntries(Object.entries(value).filter(([, entry]) => present(entry)));

/** workout.py ExecutableStep / RepeatGroup defaults with model_dump(exclude_none=True). */
function workoutStep(raw: unknown, path: string): Json {
  if (!isRecord(raw)) throw new Error(`${path} must be an object`);
  const step = withoutNulls(raw);
  if (!present(step.stepOrder)) throw new Error(`${path}.stepOrder is required`);
  const repeat = step.type === 'RepeatGroupDTO' || (step.type === undefined && (present(step.workoutSteps) || present(step.numberOfIterations)));
  if (!repeat) return { type: 'ExecutableStepDTO', ...step };
  if (!present(step.numberOfIterations)) throw new Error(`${path}.numberOfIterations is required for a repeat group`);
  if (!Array.isArray(step.workoutSteps)) throw new Error(`${path}.workoutSteps must be a list`);
  return { type: 'RepeatGroupDTO', smartRepeat: false, ...step, workoutSteps: step.workoutSteps.map((child, index) => workoutStep(child, `${path}.workoutSteps[${index}]`)) };
}

/** workout.py:200 BaseWorkout.to_dict() for the typed upload helpers (workouts.py:152-320). */
function typedWorkout(operation: string, raw: Json): Json {
  const workout = withoutNulls(raw);
  if (typeof workout.workoutName !== 'string' || !workout.workoutName.trim()) throw new Error('workoutName is required');
  const segments = workout.workoutSegments;
  if (!Array.isArray(segments) || segments.length === 0) throw new Error('workoutSegments must be a non-empty list');
  if (!present(workout.estimatedDurationInSecs)) throw new Error('estimatedDurationInSecs is required (seconds; 0 if unknown)');
  const sportType = isRecord(workout.sportType) ? workout.sportType : lookup(WORKOUT_SPORTS, operation) ?? {};
  return {
    ...workout,
    sportType,
    estimatedDurationInSecs: toInteger(workout.estimatedDurationInSecs, 'estimatedDurationInSecs'),
    author: isRecord(workout.author) ? workout.author : {},
    workoutSegments: segments.map((rawSegment, index) => {
      if (!isRecord(rawSegment)) throw new Error(`workoutSegments[${index}] must be an object`);
      const segment = withoutNulls(rawSegment);
      if (!present(segment.segmentOrder)) throw new Error(`workoutSegments[${index}].segmentOrder is required`);
      if (!Array.isArray(segment.workoutSteps)) throw new Error(`workoutSegments[${index}].workoutSteps must be a list`);
      return {
        ...segment,
        sportType: isRecord(segment.sportType) ? segment.sportType : sportType,
        workoutSteps: segment.workoutSteps.map((step, stepIndex) => workoutStep(step, `workoutSegments[${index}].workoutSteps[${stepIndex}]`)),
      };
    }),
  };
}

function typedWorkoutUpload(sport: string): CompositeSpec {
  return define({
    arguments: {
      workout: 'object or JSON string, optional. The workout; alternatively pass its fields as the body.',
      workoutName: 'string, required. Workout name.',
      estimatedDurationInSecs: 'integer, required. Estimated duration in seconds (0 if unknown).',
      workoutSegments: `list, required. [{ segmentOrder, sportType? (defaults to ${sport}), workoutSteps: [...] }]; steps are ExecutableStepDTO objects (stepOrder, stepType, endCondition, endConditionValue, targetType, ...) or RepeatGroupDTO objects (stepOrder, numberOfIterations, workoutSteps). See get_workout_by_id for real examples.`,
      sportType: `object, optional (default the ${sport} sport type).`,
      description: 'string, optional.',
    },
    open: true,
    rawBody: true,
    notes: 'Fills the sport type, author {}, step "type" and repeat-group smartRepeat defaults like the Python typed models, drops null fields, then POSTs to workout-service. Extra Garmin fields are passed through.',
    async run(context, args) {
      const nested = args.object('workout');
      const { body } = context.input;
      const raw = nested ?? (typeof body === 'string' ? parseJsonObject(body, 'body') : { ...args.rest });
      if (!nested) {
        for (const key of ['workoutName', 'estimatedDurationInSecs', 'workoutSegments', 'sportType', 'description']) {
          if (args.supplied(key)) raw[key] = args.value(key);
        }
      }
      return context.call(context.definition.id, { body: typedWorkout(context.definition.id, raw) });
    },
  });
}

// ---------------------------------------------------------------------------
// Composite registry
// ---------------------------------------------------------------------------

export const COMPOSITES: Readonly<Record<string, CompositeSpec>> = {
  // ------------------------------------------------------------------ profile (base.py)

  // base.py:853 update_user_settings: overlay on the current settings; object values merge one level deep.
  update_user_settings: define({
    arguments: {
      settings: 'object, required unless the changes are passed as the body itself. Keys of get_user_profile to change, e.g. { "userData": { "measurementSystem": "metric" } }. Any nested object is merged one level deep with the current value.',
    },
    open: true,
    example: { settings: { userData: { measurementSystem: 'metric' } } },
    async run(context, args) {
      const nested = args.object('settings');
      if (nested && Object.keys(args.rest).length) throw new Error('Pass the changes inside "settings" or as top-level keys, not both');
      const settings = nested ?? args.rest;
      if (!Object.keys(settings).length) throw new Error('settings must be a non-empty object');
      const current = await context.call('get_user_profile');
      const payload: Json = isRecord(current) ? { ...current } : {};
      for (const [key, value] of Object.entries(settings)) {
        const existing = payload[key];
        payload[key] = isRecord(value) && isRecord(existing) ? { ...existing, ...value } : value;
      }
      return sendJson(context, 'PUT', context.definition.path, payload);
    },
  }),

  // base.py:879 set_primary_training_device: PUT { deviceId }.
  set_primary_training_device: define({
    arguments: { deviceId: 'integer, required. Device ID from get_devices.' },
    example: { deviceId: 3456789012 },
    async run(context, args) {
      return context.call('set_primary_training_device', { body: { deviceId: args.id('deviceId', true) } });
    },
  }),

  // base.py:915 request_reload: POST .../epoch/request/{date}[/{deviceId}].
  request_reload: define({
    arguments: {
      date: 'string YYYY-MM-DD, required. Day whose offloaded wellness data Garmin should regenerate.',
      deviceId: 'integer, optional. Limit the reload to one device (from get_devices).',
    },
    aliases: { calendarDate: 'date', cdate: 'date' },
    example: { date: '2026-11-20' },
    async run(context, args) {
      const date = args.date('date', true);
      const deviceId = args.id('deviceId');
      return context.call('request_reload', { pathParams: { date, ...(deviceId === undefined ? {} : { deviceId }) } });
    },
  }),

  // ------------------------------------------------------------------ activities (activities.py)

  // activities.py:196 get_last_activity: get_activities(0, 1), last item of a list or of activityList.
  get_last_activity: define({
    arguments: {},
    notes: 'Returns the most recent activity summary, or null when the account has no activities.',
    async run(context) {
      const page = await context.call('get_activities', { params: { start: 0, limit: 1 } });
      if (Array.isArray(page)) return page.at(-1) ?? null;
      const list = asRecord(page).activityList;
      return Array.isArray(list) ? list.at(-1) ?? null : null;
    },
  }),

  // activities.py:373 get_activities_by_date: pages of 20 from start=0 until an empty page.
  get_activities_by_date: define({
    arguments: {
      startDate: 'string YYYY-MM-DD, required. First day (inclusive).',
      endDate: 'string YYYY-MM-DD, optional. Last day (inclusive); omit to include everything after startDate.',
      activityType: 'string, optional. Activity type key filter: running, cycling, swimming, multi_sport, fitness_equipment, hiking, walking or other.',
      sortOrder: '"asc" or "desc", optional. Garmin returns newest first; "asc" returns oldest first.',
    },
    example: { startDate: '2026-11-01', endDate: '2026-11-30', activityType: 'running' },
    notes: `Collects every page (20 activities each); fails after ${MAX_PAGES} pages, so use narrower ranges for very active accounts.`,
    async run(context, args) {
      const startDate = args.date('startDate', true);
      const endDate = args.date('endDate');
      const activityType = args.string('activityType');
      const sortOrder = args.string('sortOrder');
      const activities: unknown[] = [];
      let start = 0;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const params: Json = { startDate, start, limit: PAGE_SIZE };
        if (endDate) params.endDate = endDate;
        if (activityType) params.activityType = activityType;
        if (sortOrder) params.sortOrder = sortOrder;
        const data = await context.call('get_activities_by_date', { params });
        const batch = Array.isArray(data) ? data : asArray(asRecord(data).activityList);
        if (!batch.length) return activities;
        activities.push(...batch);
        start += PAGE_SIZE;
      }
      throw new Error(`Stopped after ${MAX_PAGES} pages (${activities.length} activities) without reaching the end; use a narrower date range.`);
    },
  }),

  // activities.py:605 get_activity_images: metadataDTO.activityImages of get_activity.
  get_activity_images: define({
    arguments: { activityId: 'integer, required. Activity ID.' },
    example: { activityId: 21234567890 },
    notes: 'Returns [{ imageId, url, photoDate, ... }]; the urls are presigned links that expire after 24 hours.',
    async run(context, args) {
      const activity = asRecord(await context.call('get_activity', { params: { activityId: args.id('activityId', true) } }));
      const images = asRecord(activity.metadataDTO).activityImages;
      return Array.isArray(images) ? images : [];
    },
  }),

  // activities.py:942 get_adjacent_activities: /prev and /next combined as { previous, next } ids.
  get_adjacent_activities: define({
    arguments: { activityId: 'integer, required. Activity ID.' },
    example: { activityId: 21234567890 },
    notes: 'Returns { previous, next } activity IDs (null when there is none).',
    async run(context, args) {
      const activityId = args.id('activityId', true);
      const previous = asRecord(await context.call('get_adjacent_activities', { params: { activityId } }));
      const next = asRecord(await context.call('get_adjacent_activities.next', { params: { activityId } }));
      return { previous: previous.activityId ?? null, next: next.activityId ?? null };
    },
  }),

  // activities.py:97 update_activity: PUT { ...fields, activityId: "<id>" }.
  update_activity: define({
    arguments: {
      activityId: 'integer, required. Activity to edit.',
      changes: 'object, optional. Fields to change; you may instead pass them as top-level keys. Shapes mirror get_activity: activityName, description, activityTypeDTO { typeId, typeKey, parentTypeId }, eventTypeDTO { typeId, typeKey }, metadataDTO { favorite }, accessControlRuleDTO { typeId, typeKey } (privacy).',
    },
    aliases: { fields: 'changes' },
    open: true,
    example: { activityId: 21234567890, activityName: 'Tempo run', description: '3 x 10 min at threshold' },
    async run(context, args) {
      const activityId = args.id('activityId', true);
      const changes = args.object('changes') ?? args.rest;
      if (!Object.keys(changes).length) throw new Error('Pass at least one activity field to change');
      return context.call('update_activity', { params: { activityId }, body: { ...changes, activityId: String(activityId) } });
    },
  }),

  // activities.py:119 set_activity_name: PUT { activityId: "<id>", activityName }.
  set_activity_name: define({
    arguments: { activityId: 'integer, required. Activity ID.', name: 'string, required. New activity title.' },
    aliases: { activityName: 'name', title: 'name' },
    example: { activityId: 21234567890, name: 'Sunday long run' },
    async run(context, args) {
      const activityId = args.id('activityId', true);
      return context.call('set_activity_name', { params: { activityId }, body: { activityId: String(activityId), activityName: args.string('name', true) } });
    },
  }),

  // activities.py:127 set_activity_type: PUT { activityId, activityTypeDTO: { typeId, typeKey, parentTypeId } }.
  set_activity_type: define({
    arguments: {
      activityId: 'integer, required. Activity ID.',
      typeKey: 'string, required. Activity type key, e.g. running, trail_running, indoor_cycling (see get_activity_types).',
      typeId: 'integer, optional. Garmin type ID; looked up from get_activity_types when omitted.',
      parentTypeId: 'integer, optional. Parent type ID; looked up from get_activity_types when omitted.',
    },
    aliases: { activityType: 'typeKey' },
    example: { activityId: 21234567890, typeKey: 'trail_running' },
    async run(context, args) {
      const activityId = args.id('activityId', true);
      let typeKey = args.text('typeKey', true).trim();
      let typeId = args.value('typeId') === undefined ? undefined : toInteger(args.value('typeId'), 'typeId');
      let parentTypeId = args.value('parentTypeId') === undefined ? undefined : toInteger(args.value('parentTypeId'), 'parentTypeId');
      if (typeId === undefined || parentTypeId === undefined) {
        const types = asArray(await context.call('get_activity_types')).map(asRecord);
        const match = types.find((type) => typeof type.typeKey === 'string' && type.typeKey.toLowerCase() === typeKey.toLowerCase());
        if (!match) throw new Error(`Unknown activity type "${typeKey}"; use a typeKey from get_activity_types`);
        typeKey = String(match.typeKey);
        typeId ??= toInteger(match.typeId, 'typeId');
        parentTypeId ??= toInteger(match.parentTypeId, 'parentTypeId');
      }
      return context.call('set_activity_type', { params: { activityId }, body: { activityId: String(activityId), activityTypeDTO: { typeId, typeKey, parentTypeId } } });
    },
  }),

  // activities.py:148 set_activity_description: PUT { activityId: "<id>", description }.
  set_activity_description: define({
    arguments: { activityId: 'integer, required. Activity ID.', description: 'string, required. New description ("" clears it).' },
    example: { activityId: 21234567890, description: 'Felt strong on the hills.' },
    async run(context, args) {
      const activityId = args.id('activityId', true);
      return context.call('set_activity_description', { params: { activityId }, body: { activityId: String(activityId), description: args.string('description', true) } });
    },
  }),

  // activities.py:803 set_activity_favorite: PUT { activityId: "<id>", metadataDTO: { favorite } }.
  set_activity_favorite: define({
    arguments: { activityId: 'integer, required. Activity ID.', favorite: 'boolean, optional (default true). false removes the favorite mark.' },
    example: { activityId: 21234567890, favorite: true },
    async run(context, args) {
      const activityId = args.id('activityId', true);
      return context.call('set_activity_favorite', { params: { activityId }, body: { activityId: String(activityId), metadataDTO: { favorite: args.boolean('favorite') ?? true } } });
    },
  }),

  // activities.py:162 create_manual_activity: private activity, km -> m and minutes -> s.
  create_manual_activity: define({
    arguments: {
      activityType: 'string, required. Activity type key without the "activity_type_" prefix, e.g. running, cycling, walking, strength_training, resort_skiing (see get_activity_types).',
      name: 'string, required. Activity title.',
      startTime: 'string, required unless date and time are given. Local start time YYYY-MM-DDTHH:mm[:ss] without an offset.',
      date: 'string YYYY-MM-DD, optional. Local start date (with time; default today when only time is given).',
      time: 'string HH:mm or HH:mm:ss, optional. Local start time of day.',
      durationMinutes: 'number, required unless durationSeconds is given. Duration in minutes (e.g. 45 or 12.5).',
      durationSeconds: 'number, optional. Duration in seconds instead of minutes.',
      distanceKm: 'number, optional (default 0). Distance in kilometres.',
      distanceMeters: 'number, optional. Distance in metres instead of kilometres.',
      timeZone: 'string, optional. IANA timezone of the activity, e.g. Europe/Paris (default your Garmin timezone).',
    },
    aliases: { typeKey: 'activityType', activityName: 'name', title: 'name', startDatetime: 'startTime', startTimeLocal: 'startTime', timezone: 'timeZone' },
    example: { activityType: 'running', name: 'Treadmill run', date: '2026-11-22', time: '18:05', durationMinutes: 32, distanceKm: 5.4 },
    notes: 'Creates a private activity; Garmin estimates calories automatically.',
    async run(context, args) {
      const typeKey = args.text('activityType', true).trim().toLowerCase();
      if (!/^[a-z0-9_]+$/.test(typeKey)) throw new Error(`activityType must be an activity type key such as running, got: ${show(typeKey)}`);
      const name = args.text('name', true);
      const startText = args.string('startTime');
      const date = args.date('date');
      const time = args.string('time');
      let start: Wall;
      if (startText) {
        if (date !== undefined || time !== undefined) throw new Error('Pass either startTime or date/time, not both');
        if (!/[T ]\d/.test(startText.trim())) throw new Error('startTime must include a time of day, e.g. 2026-11-22T18:05');
        const parsed = parseDateTime(startText, 'startTime');
        if (parsed.offsetMinutes !== null) throw new Error('startTime must be local time without an offset; pass timeZone separately');
        start = parsed.wall;
      } else {
        if (!time) throw new Error('Pass startTime, or date and time, for the activity start');
        start = { ...splitDate(date ?? await context.today()), ...parseClock(time, 'time') };
      }
      const seconds = args.number('durationSeconds');
      if (seconds !== undefined && args.value('durationMinutes') !== undefined) throw new Error('Pass durationMinutes or durationSeconds, not both');
      const duration = seconds !== undefined ? toPositive(seconds, 'durationSeconds') : toPositive(args.number('durationMinutes', true), 'durationMinutes') * 60;
      const meters = args.number('distanceMeters');
      if (meters !== undefined && args.value('distanceKm') !== undefined) throw new Error('Pass distanceKm or distanceMeters, not both');
      const distanceValue = meters ?? (args.number('distanceKm') ?? 0) * 1000;
      if (distanceValue < 0) throw new Error('distance cannot be negative');
      const timeZone = checkTimeZone(args.string('timeZone') ?? await context.timeZone(), 'timeZone');
      return context.call('create_manual_activity', {
        body: {
          activityTypeDTO: { typeKey },
          accessControlRuleDTO: { typeId: 2, typeKey: 'private' },
          timeZoneUnitDTO: { unitKey: timeZone },
          activityName: name,
          metadataDTO: { autoCalcCalories: true },
          summaryDTO: { startTimeLocal: formatWall(start), distance: distanceValue, duration },
        },
      });
    },
  }),

  // ------------------------------------------------------------------ achievements & goals (achievements.py)

  // achievements.py:71 get_in_progress_badges: earned + available, filtered, merged by badgeId.
  get_in_progress_badges: define({
    arguments: {},
    notes: 'Returns earned (repeatable) and available badges with progress that is not complete; available entries win on duplicate badgeId.',
    async run(context) {
      const earned = asArray(await context.call('get_earned_badges')).filter(badgeInProgress);
      const available = asArray(await context.call('get_available_badges')).filter(badgeInProgress);
      const combined = new Map<unknown, unknown>();
      for (const badge of [...earned, ...available]) combined.set(asRecord(badge).badgeId, badge);
      return [...combined.values()];
    },
  }),

  // achievements.py:156 get_goals: pages until empty, Sec-Fetch-Site: same-origin (#431).
  get_goals: define({
    arguments: {
      status: '"active", "future" or "past", optional (default "active").',
      start: 'integer >= 1, optional (default 1). 1-based index of the first goal.',
      limit: 'integer >= 1, optional (default 30). Page size used while collecting every page.',
    },
    example: { status: 'active' },
    notes: `Collects every page (fails after ${MAX_PAGES} pages).`,
    async run(context, args) {
      const status = oneOf((args.string('status') ?? 'active').trim().toLowerCase(), ['active', 'future', 'past'], 'status');
      let start = toPositiveInteger(args.value('start') ?? 1, 'start');
      const limit = toPositiveInteger(args.value('limit') ?? 30, 'limit');
      const goals: unknown[] = [];
      for (let page = 0; page < MAX_PAGES; page += 1) {
        // goal-service hides newer goal types unless this fetch-metadata header is sent.
        const response = await context.client.request({ path: context.definition.path, query: { status, start, limit, sortOrder: 'asc' }, headers: { 'Sec-Fetch-Site': 'same-origin' } });
        const batch = asArray(parseBody(response));
        if (!batch.length) return goals;
        goals.push(...batch);
        start += limit;
      }
      throw new Error(`Stopped after ${MAX_PAGES} pages (${goals.length} goals) without reaching the end.`);
    },
  }),

  // achievements.py:287 set_daily_goal: PUT .../effective/{dashed-type|WEIGHT_GRAMS}/{date} { goalValue, goalType }.
  set_daily_goal: define({
    arguments: {
      goalType: 'string, required. Goal key from get_effective_goals: INTENSITY_MINUTES, FLOORS_CLIMBED, HYDRATION or WEIGHT_GRAMS (case-insensitive). For steps use set_steps_goal.',
      value: 'number, required. New goal in the goal\'s unit: minutes, floors, millilitres (HYDRATION) or grams (WEIGHT_GRAMS).',
      date: 'string YYYY-MM-DD, optional (default today). Day the goal takes effect.',
    },
    aliases: { goalValue: 'value', calendarDate: 'date', cdate: 'date' },
    example: { goalType: 'FLOORS_CLIMBED', value: 12 },
    async run(context, args) {
      const goalType = toKey(args.value('goalType'), 'goalType');
      const value = toPositive(args.number('value', true), 'value');
      const date = args.date('date') ?? await context.today();
      const slug = goalType === 'WEIGHT_GRAMS' ? goalType : goalType.toLowerCase().replaceAll('_', '-');
      return context.call('set_daily_goal', { params: { goalType: slug, date }, body: { goalValue: value, goalType } });
    },
  }),

  // ------------------------------------------------------------------ body (body.py)

  // body.py:25 get_stats_and_body: daily summary merged with body-composition totalAverage.
  get_stats_and_body: define({
    arguments: { date: 'string YYYY-MM-DD, optional (default today).' },
    aliases: { calendarDate: 'date', cdate: 'date' },
    example: { date: '2026-11-22' },
    notes: 'Returns the get_stats daily summary with the day\'s average body-composition fields (weight, bmi, bodyFat, ...) merged in.',
    async run(context, args) {
      const date = args.date('date') ?? await context.today();
      const stats = await context.call('get_stats', { params: { calendarDate: date } });
      if (!isRecord(stats) || !truthy(stats)) throw new Error(`Garmin returned no daily summary for ${date}`);
      if (stats.privacyProtected === true) throw new Error('Garmin marked this daily summary as privacy protected; sign in again to read it.');
      const body = asRecord(await context.call('get_body_composition', { params: { startDate: date, endDate: date } }));
      return { ...stats, ...(isRecord(body.totalAverage) ? body.totalAverage : {}) };
    },
  }),

  // body.py:57 add_body_composition: FIT weight_scale file uploaded as body_composition.fit.
  add_body_composition: define({
    arguments: {
      weight: 'number, required. Body weight in kg (or lbs with unit "lbs").',
      unit: '"kg" or "lbs", optional (default "kg"). Unit of weight, visceralFatMass, boneMass and muscleMass.',
      percentFat: 'number, optional. Body fat, percent.',
      percentHydration: 'number, optional. Body water, percent.',
      visceralFatMass: 'number, optional. Visceral fat mass (kg/lbs).',
      boneMass: 'number, optional. Bone mass (kg/lbs).',
      muscleMass: 'number, optional. Skeletal muscle mass (kg/lbs).',
      basalMet: 'number, optional. Basal metabolic rate, kcal/day.',
      activeMet: 'number, optional. Active metabolic rate, kcal/day.',
      physiqueRating: 'integer, optional. Physique rating reported by the scale (1-9).',
      metabolicAge: 'integer, optional. Metabolic age in years.',
      visceralFatRating: 'integer, optional. Visceral fat rating reported by the scale.',
      bmi: 'number, optional. Body mass index.',
      ...MOMENT_ARGUMENTS,
    },
    aliases: { unitKey: 'unit', bodyFat: 'percentFat', bodyWater: 'percentHydration' },
    example: { weight: 72.4, percentFat: 18.2, muscleMass: 33.1, date: '2026-11-23', time: '07:05' },
    notes: 'Encodes a FIT weight-scale record (like a smart scale) and uploads it; the response is Garmin\'s upload result.',
    async run(context, args) {
      const factor = weightUnit(args.string('unit')) === 'lbs' ? 0.45359237 : 1;
      const mass = (name: string): number | undefined => {
        const value = args.number(name);
        if (value === undefined) return undefined;
        if (value < 0) throw new Error(`${name} cannot be negative`);
        return value * factor;
      };
      const optional = (name: string): number | undefined => {
        const value = args.number(name);
        if (value !== undefined && value < 0) throw new Error(`${name} cannot be negative`);
        return value;
      };
      const values: BodyCompositionValues = {
        weight: toPositive(args.number('weight', true), 'weight') * factor,
        percentFat: optional('percentFat'), percentHydration: optional('percentHydration'),
        visceralFatMass: mass('visceralFatMass'), boneMass: mass('boneMass'), muscleMass: mass('muscleMass'),
        basalMet: optional('basalMet'), activeMet: optional('activeMet'), physiqueRating: optional('physiqueRating'),
        metabolicAge: optional('metabolicAge'), visceralFatRating: optional('visceralFatRating'), bmi: optional('bmi'),
      };
      const moment = await momentFrom(context, args);
      const fit = encodeBodyCompositionFit(values, moment.utcMs, Date.now());
      const form = new FormData();
      form.append('file', new Blob([fit], { type: 'application/octet-stream' }), 'body_composition.fit');
      return parseBody(await context.client.request({ method: 'POST', path: context.definition.path, formData: form }));
    },
  }),

  // body.py:107 add_weigh_in: { date, dateTimestamp, gmtTimestamp, unitKey, sourceType, value }.
  add_weigh_in: define({
    arguments: {
      weight: 'number, required. Body weight in the chosen unit, e.g. 72.4.',
      unit: '"kg" or "lbs", optional (default "kg"). "lb" and "pounds" are accepted.',
      ...MOMENT_ARGUMENTS,
    },
    aliases: { value: 'weight', unitKey: 'unit' },
    example: { weight: 72.4, unit: 'kg', date: '2026-11-23', time: '07:05' },
    async run(context, args) {
      const weight = toPositive(args.number('weight', true), 'weight');
      const unitKey = weightUnit(args.string('unit'));
      const moment = await momentFrom(context, args);
      return context.call('add_weigh_in', {
        body: { date: wallDate(moment.local), dateTimestamp: formatWall(moment.local), gmtTimestamp: formatUtc(moment.utcMs), unitKey, sourceType: 'MANUAL', value: weight },
      });
    },
  }),

  // body.py:142 add_weigh_in_with_timestamps: explicit local/GMT timestamps (naive GMT means UTC).
  add_weigh_in_with_timestamps: define({
    arguments: {
      weight: 'number, required. Body weight in the chosen unit.',
      unit: '"kg" or "lbs", optional (default "kg").',
      dateTimestamp: 'string, optional. Local date-time of the weigh-in, e.g. 2026-11-23T07:05:00 (default now in your Garmin timezone).',
      gmtTimestamp: 'string, optional. The same instant in UTC, e.g. 2026-11-22T21:05:00; a value without an offset is read as UTC (default derived from dateTimestamp and your Garmin timezone).',
    },
    aliases: { value: 'weight', unitKey: 'unit', localTimestamp: 'dateTimestamp', timestamp: 'dateTimestamp' },
    example: { weight: 72.4, dateTimestamp: '2026-11-23T07:05:00' },
    async run(context, args) {
      const unitKey = weightUnit(args.string('unit'));
      const timeZone = await context.timeZone();
      const localText = args.string('dateTimestamp');
      const local = localText ? momentOf(parseDateTime(localText, 'dateTimestamp'), timeZone) : nowMoment(timeZone);
      const gmtText = args.string('gmtTimestamp');
      let gmtMs = local.utcMs;
      if (gmtText) {
        const parsed = parseDateTime(gmtText, 'gmtTimestamp');
        gmtMs = wallAsUtc(parsed.wall) - (parsed.offsetMinutes ?? 0) * 60_000;
      }
      const weight = toPositive(args.number('weight', true), 'weight');
      return context.call('add_weigh_in_with_timestamps', {
        body: { dateTimestamp: formatWall(local.local), gmtTimestamp: formatUtc(gmtMs), unitKey, sourceType: 'MANUAL', value: weight },
      });
    },
  }),

  // body.py:219 delete_weigh_ins: day view, refuse several samples unless deleteAll, one DELETE each.
  delete_weigh_ins: define({
    arguments: {
      date: 'string YYYY-MM-DD, required. Day whose weigh-ins to delete.',
      deleteAll: 'boolean, optional (default false). Must be true when the day has more than one weigh-in.',
    },
    aliases: { calendarDate: 'date', cdate: 'date' },
    example: { date: '2026-11-23' },
    notes: 'Returns { date, deleted, samplePks }. Refuses (without deleting anything) when several weigh-ins exist and deleteAll is not true.',
    async run(context, args) {
      const date = args.date('date', true);
      const deleteAll = args.boolean('deleteAll') ?? false;
      const day = asRecord(await context.call('get_daily_weigh_ins', { params: { date } }));
      const samples = asArray(day.dateWeightList).map(asRecord);
      if (!samples.length) return { date, deleted: 0, samplePks: [], message: `No weigh-ins found on ${date}` };
      const samplePks = samples.map((sample) => toPositiveInteger(sample.samplePk, 'samplePk'));
      if (samples.length > 1 && !deleteAll) {
        throw new Error(`Found ${samples.length} weigh-ins on ${date} (samplePk ${samplePks.join(', ')}). Pass deleteAll: true to delete all of them, or use delete_weigh_in for one.`);
      }
      for (const weightPk of samplePks) await context.call('delete_weigh_in', { params: { date, weightPk } });
      return { date, deleted: samplePks.length, samplePks };
    },
  }),

  // body.py:241 set_blood_pressure: local/GMT timestamps, range checks, optional pulse.
  set_blood_pressure: define({
    arguments: {
      systolic: 'integer, required. Systolic pressure in mmHg (70-260).',
      diastolic: 'integer, required. Diastolic pressure in mmHg (40-150).',
      pulse: 'integer, optional. Pulse in beats per minute (20-250).',
      notes: 'string, optional (default ""). Note stored with the reading.',
      ...MOMENT_ARGUMENTS,
    },
    aliases: { heartRate: 'pulse', note: 'notes' },
    example: { systolic: 121, diastolic: 79, pulse: 62, date: '2026-11-23', time: '08:00' },
    async run(context, args) {
      const moment = await momentFrom(context, args);
      const reading = (name: string, low: number, high: number, required: boolean): number | undefined => {
        const raw = args.value(name);
        if (raw === undefined) {
          if (required) throw new Error(`Missing required argument "${name}" for set_blood_pressure`);
          return undefined;
        }
        const value = toNumber(raw, name);
        if (!Number.isInteger(value) || value < low || value > high) throw new Error(`${name} must be an integer between ${low} and ${high}`);
        return value;
      };
      const systolic = reading('systolic', 70, 260, true);
      const diastolic = reading('diastolic', 40, 150, true);
      const pulse = reading('pulse', 20, 250, false);
      const body: Json = {
        measurementTimestampLocal: formatWall(moment.local), measurementTimestampGMT: formatUtc(moment.utcMs),
        systolic, diastolic, sourceType: 'MANUAL', notes: args.string('notes') ?? '',
      };
      if (pulse !== undefined) body.pulse = pulse;
      return context.call('set_blood_pressure', { body });
    },
  }),

  // body.py:284 update_blood_pressure: PUT { ...measurement, notes } (Garmin keeps only the note).
  update_blood_pressure: define({
    arguments: {
      notes: 'string, required. The new note ("" clears it).',
      measurement: 'object, optional. The reading from get_blood_pressure (measurementSummaries[].measurements[]), including version.',
      version: 'integer, optional. Instead of measurement: the reading\'s version (its ID in get_blood_pressure); requires date.',
      date: 'string YYYY-MM-DD, optional. Local date of the reading, used with version to look it up.',
    },
    aliases: { note: 'notes', calendarDate: 'date' },
    open: true,
    example: { version: 1764012345678, date: '2026-11-23', notes: 'After coffee' },
    notes: 'Garmin stores only the note on update; to correct values, delete_blood_pressure and set_blood_pressure again.',
    async run(context, args) {
      const notes = args.value('notes');
      if (typeof notes !== 'string') throw new Error('notes must be a string ("" clears the note)');
      let measurement = args.object('measurement');
      if (!measurement && args.value('version') !== undefined) {
        const version = args.value('version');
        const date = args.date('date');
        if (date) {
          const data = asRecord(await context.call('get_blood_pressure', { params: { start: date, end: date } }));
          measurement = asArray(data.measurementSummaries)
            .flatMap((summary) => asArray(asRecord(summary).measurements).map(asRecord))
            .find((entry) => String(entry.version) === String(version));
          if (!measurement) throw new Error(`No blood-pressure reading with version ${String(version)} on ${date}; check get_blood_pressure`);
        } else if (Object.keys(args.rest).length) {
          measurement = { ...args.rest, version };
        } else {
          throw new Error('Pass date with version so the reading can be looked up, or pass the full measurement');
        }
      }
      if (!measurement || !truthy(measurement.version)) throw new Error('measurement must be a blood pressure entry with a version (see get_blood_pressure)');
      return context.call('update_blood_pressure', { body: { ...measurement, notes } });
    },
  }),

  // ------------------------------------------------------------------ metrics (metrics.py)

  // metrics.py:105 get_lactate_threshold: latest (power + merged threshold entries) or range (3 series).
  get_lactate_threshold: define({
    arguments: {
      latest: 'boolean, optional (default true unless startDate/endDate are given). Current running lactate threshold: speed, heart rate and running power.',
      startDate: 'string YYYY-MM-DD, optional. Start of a history range (switches to range mode).',
      endDate: 'string YYYY-MM-DD, optional (default today). End of the history range.',
      aggregation: '"daily", "weekly", "monthly" or "yearly", optional (default "daily"). Range mode only.',
    },
    example: { startDate: '2026-06-01', endDate: '2026-11-30', aggregation: 'monthly' },
    notes: 'Latest mode returns { speed_and_heart_rate, power }; range mode returns { speed, heart_rate, power } series (speed in m/s).',
    async run(context, args) {
      const startDate = args.date('startDate');
      const endDate = args.date('endDate');
      const latest = args.boolean('latest');
      if (latest === true && (startDate || endDate)) throw new Error('Pass latest: true or a startDate/endDate range, not both');
      if (latest !== false && !startDate && !endDate) {
        const power = await context.call('get_lactate_threshold.latest-power', { params: { date: await context.today() } });
        const powerRecord = Array.isArray(power) && power.length ? power[0] : isRecord(power) ? power : {};
        const merged: Json = { userProfilePK: null, version: null, calendarDate: null, sequence: null, speed: null, heartRate: null, heartRateCycling: null };
        // Garmin returns near-duplicate entries; combine them (speed carries the identifying fields).
        for (const entry of asArray(await context.call('get_lactate_threshold')).map(asRecord)) {
          if (present(entry.speed)) {
            for (const key of ['userProfilePK', 'version', 'calendarDate', 'sequence'] as const) merged[key] = entry[key] ?? null;
            merged.speed = entry.speed;
          }
          const heartRate = entry.heartRate || entry.hearRate;
          if (present(heartRate)) merged.heartRate = heartRate;
          if (present(entry.heartRateCycling)) merged.heartRateCycling = entry.heartRateCycling;
        }
        return { speed_and_heart_rate: merged, power: powerRecord };
      }
      if (!startDate) throw new Error('startDate is required for a lactate-threshold range (or omit dates for the latest values)');
      const end = endDate ?? await context.today();
      if (startDate > end) throw new Error('start date cannot be after end date');
      const aggregation = oneOf((args.string('aggregation') ?? 'daily').toLowerCase(), ['daily', 'weekly', 'monthly', 'yearly'], 'aggregation');
      const params = { start: startDate, end, aggregation };
      const power = await context.call('get_lactate_threshold.range-power', { params });
      const speed = await context.call('get_lactate_threshold.range-speed', { params });
      const heartRate = await context.call('get_lactate_threshold.range-heart-rate', { params });
      return { speed, heart_rate: heartRate, power };
    },
  }),

  // metrics.py:227 get_morning_training_readiness: AFTER_WAKEUP_RESET entry, else the first entry.
  get_morning_training_readiness: define({
    arguments: { date: 'string YYYY-MM-DD, optional (default today).' },
    aliases: { calendarDate: 'date', cdate: 'date' },
    example: { date: '2026-11-23' },
    notes: 'Returns the training-readiness snapshot computed after waking (Morning Report), or null when the day has none.',
    async run(context, args) {
      const date = args.date('date') ?? await context.today();
      const data = await context.call('get_morning_training_readiness', { params: { date } });
      if (!truthy(data)) return null;
      if (!Array.isArray(data)) return data;
      return data.find((entry) => asRecord(entry).inputContext === 'AFTER_WAKEUP_RESET') ?? data[0];
    },
  }),

  // metrics.py:365 get_race_predictions: no arguments -> latest; dates (+ type) -> daily/monthly range.
  get_race_predictions: define({
    arguments: {
      startDate: 'string YYYY-MM-DD, optional. Start of a prediction history (requires endDate; at most one year before it).',
      endDate: 'string YYYY-MM-DD, optional. End of the history.',
      type: '"daily" or "monthly", optional (default "daily" when dates are given).',
    },
    aliases: { aggregation: 'type', fromCalendarDate: 'startDate', toCalendarDate: 'endDate' },
    example: { startDate: '2026-01-01', endDate: '2026-11-30', type: 'monthly' },
    notes: 'Without arguments returns the current 5K, 10K, half-marathon and marathon predictions (seconds).',
    async run(context, args) {
      const startDate = args.date('startDate');
      const endDate = args.date('endDate');
      const type = args.string('type');
      const aggregation = type === undefined ? undefined : oneOf(type.toLowerCase(), ['daily', 'monthly'], 'type');
      if (!startDate && !endDate && !aggregation) return context.call('get_race_predictions');
      if (!startDate || !endDate) throw new Error('Pass both startDate and endDate for a prediction history, or no arguments for the current predictions');
      if (daysBetween(startDate, endDate) > 366) throw new Error('startDate cannot be more than one year before endDate');
      return context.call('get_race_predictions.range', { params: { aggregation: aggregation ?? 'daily', fromCalendarDate: startDate, toCalendarDate: endDate } });
    },
  }),

  // ------------------------------------------------------------------ health (health.py)

  // health.py:98 get_daily_steps: one request up to 28 days, otherwise 28-day chunks concatenated.
  get_daily_steps: define({
    arguments: { ...RANGE_ARGUMENTS },
    aliases: RANGE_ALIASES,
    example: { start: '2026-10-01', end: '2026-11-30' },
    notes: 'Ranges over 28 days are fetched in 28-day chunks and concatenated.',
    async run(context, args) {
      const [start, end] = dateRange(args);
      if (daysBetween(start, end) + 1 <= 28) return context.call('get_daily_steps', { params: { start, end } });
      const results: unknown[] = [];
      for (const [chunkStart, chunkEnd] of dateChunks(start, end, 28)) {
        const chunk = await context.call('get_daily_steps', { params: { start: chunkStart, end: chunkEnd } });
        if (Array.isArray(chunk)) results.push(...chunk);
      }
      return results;
    },
  }),

  // health.py:285 add_hydration_data: { calendarDate, timestampLocal, valueInML, userProfileId? }.
  add_hydration_data: define({
    arguments: {
      amount: 'number, required. Amount to log in the chosen unit; negative values subtract. At most 10 litres.',
      unit: '"ml", "l", "oz" or "cup", optional (default "ml"). oz is the US fluid ounce (29.574 ml), cup the US cup (236.588 ml).',
      date: 'string YYYY-MM-DD, optional. Day to log on (default today; with only a date the entry is stamped 00:00).',
      time: 'string HH:mm or HH:mm:ss, optional. Local time of the entry (on date, default today).',
      timestamp: 'string, optional. Instead of time: local ISO date-time such as 2026-11-23T14:05:00 (must fall on date if both are given).',
    },
    aliases: { valueInML: 'amount', valueInMl: 'amount', value: 'amount', calendarDate: 'date', cdate: 'date' },
    example: { amount: 500, unit: 'ml' },
    async run(context, args) {
      const unit = (args.string('unit') ?? 'ml').trim().toLowerCase();
      const factor = lookup({ ml: 1, milliliter: 1, milliliters: 1, millilitre: 1, millilitres: 1, l: 1000, liter: 1000, liters: 1000, litre: 1000, litres: 1000, oz: 29.5735295625, floz: 29.5735295625, ounce: 29.5735295625, ounces: 29.5735295625, cup: 236.5882365, cups: 236.5882365 }, unit);
      if (factor === undefined) throw new Error(`unit must be ml, l, oz or cup, got: ${show(unit)}`);
      const valueInML = args.number('amount', true) * factor;
      if (Math.abs(valueInML) > 10_000) throw new Error('amount seems unreasonably high (more than 10000 ml)');
      let calendarDate = args.date('date');
      const time = args.string('time');
      const timestamp = args.string('timestamp');
      if (time && timestamp) throw new Error('Pass either time or timestamp, not both');
      let timestampLocal: string;
      if (timestamp) {
        const wall = parseDateTime(timestamp, 'timestamp').wall;
        if (calendarDate && wallDate(wall) !== calendarDate) throw new Error(`timestamp date (${wallDate(wall)}) doesn't match date (${calendarDate})`);
        calendarDate = wallDate(wall);
        timestampLocal = formatWall(wall);
      } else if (time) {
        calendarDate ??= wallDate(wallAt(Date.now(), await context.timeZone()));
        timestampLocal = formatWall({ ...splitDate(calendarDate), ...parseClock(time, 'time') });
      } else if (calendarDate) {
        timestampLocal = formatWall({ ...splitDate(calendarDate), ...MIDNIGHT });
      } else {
        const now = wallAt(Date.now(), await context.timeZone());
        calendarDate = wallDate(now);
        timestampLocal = formatWall(now);
      }
      const body: Json = { calendarDate, timestampLocal, valueInML };
      const userProfileId = await profileIdOf(context);
      if (userProfileId !== undefined) body.userProfileId = userProfileId;
      return context.call('add_hydration_data', { body });
    },
  }),

  // health.py:385 get_spo2_data: lastSevenDaysAvgSpO2 string -> number.
  get_spo2_data: define({
    arguments: { date: 'string YYYY-MM-DD, optional (default today).' },
    aliases: { calendarDate: 'date', cdate: 'date' },
    example: { date: '2026-11-23' },
    async run(context, args) {
      const data = await context.call('get_spo2_data', { params: { date: args.date('date') ?? await context.today() } });
      if (isRecord(data) && typeof data.lastSevenDaysAvgSpO2 === 'string' && data.lastSevenDaysAvgSpO2.trim()) {
        const value = Number(data.lastSevenDaysAvgSpO2);
        if (Number.isFinite(value)) return { ...data, lastSevenDaysAvgSpO2: value };
      }
      return data;
    },
  }),

  // health.py:445 get_sleep_daily: 28-day chunks, de-duplicated by calendarDate, sorted.
  get_sleep_daily: define({
    arguments: { ...RANGE_ARGUMENTS },
    aliases: RANGE_ALIASES,
    example: { start: '2026-11-01', end: '2026-11-30' },
    notes: 'Returns one individualStats row per night, sorted by calendarDate.',
    async run(context, args) {
      const [start, end] = dateRange(args);
      const rows: unknown[] = [];
      const seen = new Set<unknown>();
      for (const [chunkStart, chunkEnd] of dateChunks(start, end, 28)) {
        const data = asRecord(await context.call('get_sleep_daily', { params: { start: chunkStart, end: chunkEnd } }));
        for (const row of asArray(data.individualStats)) {
          const calendarDate = asRecord(row).calendarDate;
          if (truthy(calendarDate) && !seen.has(calendarDate)) {
            seen.add(calendarDate);
            rows.push(row);
          }
        }
      }
      return rows.sort((left, right) => byText(String(asRecord(left).calendarDate ?? ''), String(asRecord(right).calendarDate ?? '')));
    },
  }),

  // health.py:512 get_rhr_daily: metricsMap.WELLNESS_RESTING_HEART_RATE flattened, nulls dropped.
  get_rhr_daily: define({
    arguments: { ...RANGE_ARGUMENTS },
    aliases: RANGE_ALIASES,
    example: { start: '2026-11-01', end: '2026-11-30' },
    notes: 'Returns [{ calendarDate, value }] in beats per minute; days without data are omitted.',
    async run(context, args) {
      const [start, end] = dateRange(args);
      const data = asRecord(await context.call('get_rhr_daily', { params: { fromDate: start, untilDate: end } }));
      const rows = asArray(asRecord(asRecord(data.allMetrics).metricsMap).WELLNESS_RESTING_HEART_RATE).map(asRecord);
      return rows.filter((row) => present(row.value)).map((row) => ({ calendarDate: row.calendarDate ?? null, value: row.value }));
    },
  }),

  // health.py:538 get_calories_daily: active (22) and BMR (23) series merged by date.
  get_calories_daily: define({
    arguments: { ...RANGE_ARGUMENTS },
    aliases: RANGE_ALIASES,
    example: { start: '2026-11-01', end: '2026-11-30' },
    notes: 'Returns [{ calendarDate, active, resting, total }] in kilocalories, sorted by date.',
    async run(context, args) {
      const [start, end] = dateRange(args);
      const data = asRecord(await context.call('get_calories_daily', { params: { fromDate: start, untilDate: end } }));
      const metrics = asRecord(asRecord(data.allMetrics).metricsMap);
      const byDate = (key: string): Map<string, unknown> => {
        const values = new Map<string, unknown>();
        for (const row of asArray(metrics[key]).map(asRecord)) if (present(row.calendarDate) && present(row.value)) values.set(String(row.calendarDate), row.value);
        return values;
      };
      const active = byDate('WELLNESS_ACTIVE_CALORIES');
      const resting = byDate('WELLNESS_BMR_CALORIES');
      return [...new Set([...active.keys(), ...resting.keys()])].sort(byText).map((calendarDate) => {
        const activeValue = active.get(calendarDate) ?? null;
        const restingValue = resting.get(calendarDate) ?? null;
        return { calendarDate, active: activeValue, resting: restingValue, total: Number(activeValue ?? 0) + Number(restingValue ?? 0) };
      });
    },
  }),

  // health.py:631 add_jetlag_trip: validated flights, userId when known.
  add_jetlag_trip: define({
    arguments: { ...JETLAG_ARGUMENTS },
    example: {
      startDate: '2026-10-04', endDate: '2026-10-09',
      flights: [{ originLocation: 'Portland, OR', originTimezone: '-07:00', originTimestamp: '2026-10-04T15:20:00', destinationLocation: 'Melbourne, VIC', destinationTimezone: '+11:00', destinationTimestamp: '2026-10-06T06:45:00' }],
    },
    notes: 'Garmin does not geocode locations, so the UTC offsets must be right. Returns the trip with tripId and flightIds.',
    async run(context, args) {
      return context.call('add_jetlag_trip', { body: await jetlagTrip(context, args) });
    },
  }),

  // health.py:664 update_jetlag_trip: full replacement, tripId on the trip and on every flight.
  update_jetlag_trip: define({
    arguments: { tripId: 'integer, required. Trip ID from get_jetlag_trips.', ...JETLAG_ARGUMENTS },
    example: {
      tripId: 7, startDate: '2026-10-04', endDate: '2026-10-12',
      flights: [{ flightId: 5, originLocation: 'Portland, OR', originTimezone: '-07:00', originTimestamp: '2026-10-04T15:20:00', destinationLocation: 'Melbourne, VIC', destinationTimezone: '+11:00', destinationTimestamp: '2026-10-06T06:45:00' }],
    },
    notes: 'Replaces the whole trip: include every flight and keep each existing flightId from get_jetlag_trips.',
    async run(context, args) {
      const tripId = args.id('tripId', true);
      const trip = await jetlagTrip(context, args);
      trip.tripId = tripId;
      trip.flights = asArray(trip.flights).map((flight) => ({ ...asRecord(flight), tripId }));
      return context.call('update_jetlag_trip', { body: trip });
    },
  }),

  // health.py:919 set_steps_goal: GET the goal object, set userGoal/userGoalCategory, PUT it back.
  set_steps_goal: define({
    arguments: {
      steps: 'integer or null, required. New daily step goal; 0 or null restores the device\'s automatic goal.',
      date: 'string YYYY-MM-DD, optional (default today). Day the goal takes effect.',
    },
    aliases: { goal: 'steps', userGoal: 'steps', stepGoal: 'steps', calendarDate: 'date', cdate: 'date' },
    example: { steps: 9000 },
    async run(context, args) {
      if (!args.supplied('steps')) throw new Error('steps is required (pass 0 or null to restore the automatic goal)');
      const raw = args.value('steps');
      const steps = raw === undefined || raw === false || raw === 0 || raw === '0' ? 0 : toPositiveInteger(raw, 'steps');
      const date = args.date('date') ?? await context.today();
      const current = await context.call('get_steps_goal', { params: { date } });
      const body: Json = isRecord(current) ? { ...current } : { goalType: 'STEPS' };
      body.userGoal = steps;
      body.userGoalCategory = steps ? 'manual' : 'my-auto';
      return context.call('set_steps_goal', { params: { date }, body });
    },
  }),

  // ------------------------------------------------------------------ devices (devices.py)

  // devices.py:40 get_device_solar_data: single day sets end=start and singleDayView=true.
  get_device_solar_data: define({
    arguments: {
      deviceId: 'integer, required. Solar-capable device ID from get_devices.',
      startDate: 'string YYYY-MM-DD, required. First (or only) day.',
      endDate: 'string YYYY-MM-DD, optional. Last day; omit for a single-day view.',
    },
    aliases: { start: 'startDate', date: 'startDate', end: 'endDate' },
    example: { deviceId: 3456789012, startDate: '2026-11-20', endDate: '2026-11-23' },
    notes: 'Returns the deviceSolarInput object (solar intensity and battery gain).',
    async run(context, args) {
      const deviceId = args.id('deviceId', true);
      const start = args.date('startDate', true);
      const endDate = args.date('endDate');
      const data = asRecord(await context.call('get_device_solar_data', { params: { deviceId, start, end: endDate ?? start, singleDayView: endDate === undefined } }));
      if (!Object.hasOwn(data, 'deviceSolarInput')) throw new Error('Garmin returned no solar input data for this device and range');
      return data.deviceSolarInput;
    },
  }),

  // devices.py:62 get_device_alarms: settings of every device, alarms concatenated.
  get_device_alarms: define({
    arguments: {},
    notes: 'Returns the alarms configured on all registered devices.',
    async run(context) {
      const alarms: unknown[] = [];
      for (const device of asArray(await context.call('get_devices')).map(asRecord)) {
        if (!present(device.deviceId)) continue;
        const settings = asRecord(await context.call('get_device_settings', { params: { deviceId: device.deviceId } }));
        if (Array.isArray(settings.alarms)) alarms.push(...settings.alarms);
      }
      return alarms;
    },
  }),

  // devices.py:82 push_workout_to_device: resolve IDs, fetch workoutName, POST one device message.
  push_workout_to_device: define({
    arguments: {
      workoutId: 'integer, optional. Workout to send (default: the first workout in your library, as Python does).',
      deviceId: 'integer, optional. Target device (default: the device that synced last).',
    },
    example: { workoutId: 987654321, deviceId: 3456789012 },
    notes: 'Queues the workout; the watch receives it on its next sync.',
    async run(context, args) {
      let deviceId = args.id('deviceId');
      if (deviceId === undefined) {
        const lastUsed = asRecord(await context.call('get_device_last_used'));
        if (!present(lastUsed.userDeviceId)) throw new Error('Could not find the device that synced last; pass deviceId (see get_devices)');
        deviceId = toPositiveInteger(lastUsed.userDeviceId, 'deviceId');
      }
      let workoutId = args.id('workoutId');
      if (workoutId === undefined) {
        const workouts = await context.call('get_workouts', { params: { start: 0, limit: 1 } });
        const first = asRecord(asArray(workouts)[0]);
        if (!present(first.workoutId)) throw new Error('No workouts found to push.');
        workoutId = toPositiveInteger(first.workoutId, 'workoutId');
      }
      const workout = asRecord(await context.call('get_workout_by_id', { params: { workoutId } }));
      return context.call('push_workout_to_device', {
        body: [{
          deviceId, messageUrl: `workout-service/workout/FIT/${workoutId}`, messageType: 'workouts', groupName: null,
          messageName: workout.workoutName ?? null, priority: 1, fileType: 'FIT', metaDataId: workoutId,
        }],
      });
    },
  }),

  // ------------------------------------------------------------------ gear (gear.py)

  // gear.py:96 create_gear: complete v2 object, km -> integer m, minutes -> integer s.
  create_gear: define({
    arguments: {
      gearType: `${GEAR_ARGUMENTS.gearType} Required.`,
      brand: `${GEAR_ARGUMENTS.brand} Required.`,
      model: `${GEAR_ARGUMENTS.model} Required.`,
      name: `${GEAR_ARGUMENTS.name} Required.`,
      firstUseDate: `${GEAR_ARGUMENTS.firstUseDate} Optional (default today).`,
      usageType: `${GEAR_ARGUMENTS.usageType} Optional (default DISTANCE).`,
      maxUsageDistanceKm: GEAR_ARGUMENTS.maxUsageDistanceKm,
      maxUsageDurationMinutes: GEAR_ARGUMENTS.maxUsageDurationMinutes,
      notes: `${GEAR_ARGUMENTS.notes} Default "".`,
      activityTypeKeys: GEAR_ARGUMENTS.activityTypeKeys,
    },
    aliases: { type: 'gearType', maxUsageDurationMin: 'maxUsageDurationMinutes', activityTypes: 'activityTypeKeys' },
    example: { gearType: 'SHOES', brand: 'Hoka', model: 'Clifton 9', name: 'Daily trainers', firstUseDate: '2026-11-01', maxUsageDistanceKm: 700, activityTypeKeys: ['running'] },
    notes: 'Only SHOES with DISTANCE tracking is confirmed against a real account; other types are likely but unverified.',
    async run(context, args) {
      const gearType = toKey(args.value('gearType'), 'gearType');
      const usageType = toKey(args.value('usageType') ?? 'DISTANCE', 'usageType');
      const brand = args.text('brand', true);
      const model = args.text('model', true);
      const name = args.text('name', true);
      const firstUseDate = args.date('firstUseDate') ?? await context.today();
      const distance = args.value('maxUsageDistanceKm');
      const duration = args.value('maxUsageDurationMinutes');
      return context.call('create_gear', {
        body: {
          uuid: null, gearType, brand, model, name, firstUseDate, maxUsageDate: null,
          maxUsageDistanceMeters: distance === undefined ? 0 : gearMeters(distance, 'maxUsageDistanceKm'),
          maxUsageDurationSeconds: duration === undefined ? 0 : gearSeconds(duration, 'maxUsageDurationMinutes'),
          usageType, notes: args.string('notes') ?? '', associatedActivityTypes: gearActivityTypes(args.strings('activityTypeKeys') ?? []),
        },
      });
    },
  }),

  // gear.py:378 update_gear: GET the complete object, change given fields, PUT, GET again.
  update_gear: define({
    arguments: {
      gearUuid: 'string, required. Dashed v2 gear UUID from get_gear_list / get_gear_details.',
      name: `${GEAR_ARGUMENTS.name} Optional.`,
      brand: `${GEAR_ARGUMENTS.brand} Optional.`,
      model: `${GEAR_ARGUMENTS.model} Optional.`,
      gearType: `${GEAR_ARGUMENTS.gearType} Optional.`,
      usageType: `${GEAR_ARGUMENTS.usageType} Optional.`,
      firstUseDate: `${GEAR_ARGUMENTS.firstUseDate} Optional.`,
      maxUsageDistanceKm: `${GEAR_ARGUMENTS.maxUsageDistanceKm} 0 removes the threshold.`,
      maxUsageDurationMinutes: `${GEAR_ARGUMENTS.maxUsageDurationMinutes} 0 removes the threshold.`,
      notes: `${GEAR_ARGUMENTS.notes} "" clears the note.`,
      activityTypeKeys: `${GEAR_ARGUMENTS.activityTypeKeys} Replaces the current list; [] clears it.`,
    },
    aliases: { uuid: 'gearUuid', gearUUID: 'gearUuid', type: 'gearType', maxUsageDurationMin: 'maxUsageDurationMinutes', activityTypes: 'activityTypeKeys' },
    example: { gearUuid: '3c814e7a-0db1-41a4-bdb8-4944db6fb8b3', notes: 'Resoled in November', maxUsageDistanceKm: 800 },
    notes: 'Garmin requires the complete gear object, so the current object is read, changed and sent back; returns the updated object.',
    async run(context, args) {
      const gearUuid = toUuid(args.value('gearUuid'), 'gearUuid');
      const current = await context.call('get_gear_details', { params: { gearUuid } });
      if (!isRecord(current) || !truthy(current)) throw new Error(`Gear ${gearUuid} was not found (use get_gear_list for v2 UUIDs)`);
      const payload: Json = { ...current };
      for (const key of ['name', 'brand', 'model'] as const) {
        const value = args.text(key);
        if (value !== undefined) payload[key] = value;
      }
      if (args.value('gearType') !== undefined) payload.gearType = toKey(args.value('gearType'), 'gearType');
      if (args.value('usageType') !== undefined) payload.usageType = toKey(args.value('usageType'), 'usageType');
      const firstUseDate = args.date('firstUseDate');
      if (firstUseDate !== undefined) payload.firstUseDate = firstUseDate;
      const distance = args.value('maxUsageDistanceKm');
      if (distance !== undefined) payload.maxUsageDistanceMeters = toNumber(distance, 'maxUsageDistanceKm') === 0 ? 0 : gearMeters(distance, 'maxUsageDistanceKm');
      const duration = args.value('maxUsageDurationMinutes');
      if (duration !== undefined) payload.maxUsageDurationSeconds = toNumber(duration, 'maxUsageDurationMinutes') === 0 ? 0 : gearSeconds(duration, 'maxUsageDurationMinutes');
      const notes = args.string('notes');
      if (notes !== undefined) payload.notes = notes;
      const keys = args.strings('activityTypeKeys');
      if (keys !== undefined) payload.associatedActivityTypes = gearActivityTypes(keys);
      await context.call('update_gear', { params: { gearUuid }, body: payload });
      return context.call('get_gear_details', { params: { gearUuid } });
    },
  }),

  // gear.py:200 set_gear_default: PUT .../default/true, or DELETE when defaultGear is false.
  set_gear_default: define({
    arguments: {
      gearUuid: 'string, required. Legacy undashed gear UUID from get_gear (v2-only gear is not found here; use update_gear activityTypeKeys instead).',
      activityType: 'string, required. Activity type key, e.g. RUNNING (upper-cased automatically).',
      defaultGear: 'boolean, optional (default true). false removes the gear as default.',
    },
    aliases: { uuid: 'gearUuid', gearUUID: 'gearUuid', default: 'defaultGear' },
    example: { gearUuid: '3c814e7a0db141a4bdb84944db6fb8b3', activityType: 'RUNNING' },
    async run(context, args) {
      const gearUuid = toUuid(args.value('gearUuid'), 'gearUuid');
      const activityType = toKey(args.value('activityType'), 'activityType');
      const operation = (args.boolean('defaultGear') ?? true) ? 'set_gear_default' : 'set_gear_default.remove';
      try {
        return await context.call(operation, { params: { gearUuid, activityType } });
      } catch (error) {
        if (error instanceof GarminApiError && error.status === 404) {
          throw new GarminApiError(`Cannot set gear default for ${gearUuid}: gear not found (retired, removed, or v2-only gear; use update_gear with activityTypeKeys)`, 404, 'not_found');
        }
        throw error;
      }
    },
  }),

  // gear.py:365 set_gear_status: ACTIVE or RETIRED, upper-cased.
  set_gear_status: define({
    arguments: {
      gearUuid: 'string, required. Dashed v2 gear UUID.',
      status: '"ACTIVE" or "RETIRED", required (case-insensitive).',
    },
    aliases: { uuid: 'gearUuid', gearUUID: 'gearUuid' },
    example: { gearUuid: '3c814e7a-0db1-41a4-bdb8-4944db6fb8b3', status: 'RETIRED' },
    async run(context, args) {
      const gearUuid = toUuid(args.value('gearUuid'), 'gearUuid');
      const status = oneOf(args.string('status', true).trim().toUpperCase(), ['ACTIVE', 'RETIRED'], 'status');
      return context.call('set_gear_status', { params: { gearUuid, status } });
    },
  }),

  // ------------------------------------------------------------------ workouts (workouts.py)

  // workouts.py:123 update_workout: complete workout, workoutId forced to the path id.
  update_workout: define({
    arguments: {
      workoutId: 'integer, required. Workout to replace (from get_workouts).',
      workout: 'object or JSON string, optional. The complete edited workout (start from get_workout_by_id); alternatively pass its fields as the body.',
    },
    open: true,
    rawBody: true,
    example: { workoutId: 987654321, workout: { workoutName: 'Tempo 3x10', sportType: { sportTypeId: 1, sportTypeKey: 'running' }, workoutSegments: [] } },
    notes: 'Full replacement: send the whole workout, not only the changed fields. Calendar entries keep pointing at the same workoutId.',
    async run(context, args) {
      const workoutId = args.id('workoutId', true);
      const { body } = context.input;
      const workout = args.object('workout') ?? (typeof body === 'string' ? parseJsonObject(body, 'body') : args.rest);
      if (!Object.keys(workout).length) throw new Error('Pass the complete workout object (see get_workout_by_id)');
      return context.call('update_workout', { params: { workoutId }, body: { ...workout, workoutId } });
    },
  }),

  upload_running_workout: typedWorkoutUpload('running'),
  upload_cycling_workout: typedWorkoutUpload('cycling'),
  upload_swimming_workout: typedWorkoutUpload('swimming'),
  upload_strength_workout: typedWorkoutUpload('strength_training'),

  // workouts.py:352 get_next_scheduled_workout: this and next month, itemType workout, date >= today.
  get_next_scheduled_workout: define({
    arguments: {},
    notes: 'Returns the earliest workout calendar item scheduled today or later in this or next month, or {} when none. Adaptive/Coach plans may only appear in get_scheduled_workouts_by_period.',
    async run(context) {
      const today = await context.today();
      const year = Number(today.slice(0, 4));
      const month = Number(today.slice(5, 7));
      const current = asRecord(await context.call('get_scheduled_workouts', { params: { year, month } }));
      const next = asRecord(await context.call('get_scheduled_workouts', { params: month < 12 ? { year, month: month + 1 } : { year: year + 1, month: 1 } }));
      const dateOf = (item: unknown): string => String(asRecord(item).date ?? '');
      const upcoming = [...asArray(current.calendarItems), ...asArray(next.calendarItems)]
        .filter((item) => asRecord(item).itemType === 'workout' && dateOf(item) >= today)
        .sort((left, right) => byText(dateOf(left), dateOf(right)));
      return upcoming[0] ?? {};
    },
  }),

  // workouts.py:388 schedule_workout: POST { date }.
  schedule_workout: define({
    arguments: { workoutId: 'integer, required. Workout from your library.', date: 'string YYYY-MM-DD, required. Calendar day to schedule it on.' },
    aliases: { calendarDate: 'date' },
    example: { workoutId: 987654321, date: '2026-11-28' },
    async run(context, args) {
      return context.call('schedule_workout', { params: { workoutId: args.id('workoutId', true) }, body: { date: args.date('date', true) } });
    },
  }),

  // workouts.py:464 copy_workout: text/plain body with the trimmed new name.
  copy_workout: define({
    arguments: { workoutId: 'integer, required. Workout to duplicate.', name: 'string, required. Name of the copy (the body may also be just this text).' },
    aliases: { workoutName: 'name', newName: 'name' },
    rawBody: true,
    example: { workoutId: 987654321, name: 'Tempo 3x10 (hills)' },
    async run(context, args) {
      const { body } = context.input;
      const name = args.string('name') ?? (typeof body === 'string' ? body : undefined);
      if (!name || !name.trim()) throw new Error('name must be a non-empty string');
      return context.call('copy_workout', { params: { workoutId: args.id('workoutId', true) }, body: name.trim() });
    },
  }),

  // workouts.py:483 reschedule_workout: GET the entry, set calendarDate, reduce workout to { workoutId }, PUT.
  reschedule_workout: define({
    arguments: { scheduledWorkoutId: 'integer, required. Scheduled entry ID (from get_scheduled_workouts calendar items).', date: 'string YYYY-MM-DD, required. New calendar day.' },
    aliases: { calendarDate: 'date', scheduleId: 'scheduledWorkoutId' },
    example: { scheduledWorkoutId: 123456789, date: '2026-11-29' },
    async run(context, args) {
      const date = args.date('date', true);
      const scheduledWorkoutId = args.id('scheduledWorkoutId', true);
      const current = await context.call('get_scheduled_workout_by_id', { params: { scheduledWorkoutId } });
      const entry = truthy(current) ? asRecord(current) : {};
      const workout = asRecord(entry.workout);
      const payload = { ...entry, calendarDate: date, workout: truthy(workout) ? { workoutId: workout.workoutId ?? null } : null };
      return sendJson(context, 'PUT', fillPath(context.definition.path, { scheduledWorkoutId }), payload);
    },
  }),

  // ------------------------------------------------------------------ calendar & courses (training.py)

  // training.py:209 move_calendar_item: PUT { ...item, date }.
  move_calendar_item: define({
    arguments: {
      itemType: 'string, required. The calendar item\'s itemType, e.g. workout or note.',
      itemId: 'integer, required. The calendar item\'s id.',
      date: 'string YYYY-MM-DD, required. New day.',
      item: 'object, optional. The calendar item as returned by the calendar endpoints (sent with the new date).',
    },
    aliases: { calendarDate: 'date' },
    example: { itemType: 'workout', itemId: 123456789, date: '2026-11-29' },
    async run(context, args) {
      const itemType = args.string('itemType', true).trim();
      if (!/^[A-Za-z_-]+$/.test(itemType)) throw new Error('itemType must be an item type key such as workout');
      const itemId = args.id('itemId', true);
      const date = args.date('date', true);
      return context.call('move_calendar_item', { params: { itemType, itemId, date }, body: { ...(args.object('item') ?? {}), date } });
    },
  }),

  // training.py:231 create_calendar_note: POST { noteName, content, date }.
  create_calendar_note: define({
    arguments: {
      date: 'string YYYY-MM-DD, required. Calendar day.',
      name: 'string, required. Note title.',
      content: 'string, optional (default ""). Note text.',
    },
    aliases: { noteName: 'name', title: 'name', calendarDate: 'date' },
    example: { date: '2026-11-28', name: 'Race day', content: 'Easy jog in the morning' },
    async run(context, args) {
      const date = args.date('date', true);
      return context.call('create_calendar_note', { body: { noteName: args.text('name', true), content: args.string('content') ?? '', date } });
    },
  }),

  // training.py:249 update_calendar_note: PUT { id, noteName, content, date }.
  update_calendar_note: define({
    arguments: {
      noteId: 'integer, required. Note ID.',
      date: 'string YYYY-MM-DD, required. Calendar day (move the note by changing it).',
      name: 'string, required. Note title.',
      content: 'string, optional (default ""). Replaces the note text; omitting it clears the text.',
    },
    aliases: { noteName: 'name', title: 'name', calendarDate: 'date', id: 'noteId' },
    example: { noteId: 55, date: '2026-11-29', name: 'Race day', content: 'Moved to Sunday' },
    async run(context, args) {
      const noteId = args.id('noteId', true);
      const date = args.date('date', true);
      return context.call('update_calendar_note', { params: { noteId }, body: { id: noteId, noteName: args.text('name', true), content: args.string('content') ?? '', date } });
    },
  }),

  // training.py:390 set_course_favorite: POST { courseId } or DELETE .../favorites/course/{id}.
  set_course_favorite: define({
    arguments: { courseId: 'integer, required. Course ID.', favorite: 'boolean, optional (default true). false removes it from favorites.' },
    example: { courseId: 555123, favorite: true },
    async run(context, args) {
      const courseId = args.id('courseId', true);
      if (args.boolean('favorite') ?? true) return context.call('set_course_favorite', { body: { courseId } });
      return context.call('set_course_favorite.remove', { params: { courseId } });
    },
  }),

  // ------------------------------------------------------------------ women's health (womens_health.py)

  // womens_health.py:131 update_menstrual_daily_log: full-day snapshot, cleaned like Garmin's helper.
  update_menstrual_daily_log: define({
    arguments: {
      date: 'string YYYY-MM-DD, required. Day to log.',
      symptoms: `string list, optional. Any of ${MENSTRUAL_SYMPTOMS.join(', ')}.`,
      moods: `string list, optional. Any of ${MENSTRUAL_MOODS.join(', ')}.`,
      flow: `string, optional. ${MENSTRUAL_FLOW.join(', ')}.`,
      discharge: `string list, optional. Any of ${MENSTRUAL_DISCHARGE.join(', ')} (NO_DISCHARGE cannot be combined).`,
      sexDrive: `string, optional. ${MENSTRUAL_SEX_DRIVE.join(', ')}.`,
      sexualActivity: `string, optional. ${MENSTRUAL_SEXUAL_ACTIVITY.join(', ')}.`,
      notes: 'string, optional. Omit to keep the existing note; "" clears it.',
      ovulationDay: 'boolean, optional (sent as false when omitted).',
    },
    aliases: { calendarDate: 'date' },
    example: { date: '2026-09-01', flow: 'MEDIUM', symptoms: ['CRAMPS'], moods: ['FINE'] },
    notes: 'Replaces the whole day: omitted lists and flow/sexDrive/sexualActivity are cleared. Read get_menstrual_data_for_date first and pass everything to keep. At least one field is required.',
    async run(context, args) {
      const date = args.date('date', true);
      const fields = ['symptoms', 'moods', 'flow', 'discharge', 'sexDrive', 'sexualActivity', 'notes', 'ovulationDay'];
      if (!fields.some((field) => args.value(field) !== undefined)) throw new Error('at least one daily-log field must be provided; omitted lists and scalars are cleared on the server');
      const notes = args.value('notes');
      if (notes !== undefined && typeof notes !== 'string') throw new Error('notes must be a string');
      const discharge = menstrualList(args.strings('discharge'), MENSTRUAL_DISCHARGE, 'discharge');
      if (discharge?.includes('NO_DISCHARGE') && discharge.length > 1) throw new Error('discharge cannot combine NO_DISCHARGE with other values');
      const scalar = (name: string, allowed: readonly string[]): string | undefined => {
        const value = args.string(name);
        return value === undefined ? undefined : menstrualEnum(value, allowed, name);
      };
      const payload: Json = {
        calendarDate: date,
        symptoms: menstrualList(args.strings('symptoms'), MENSTRUAL_SYMPTOMS, 'symptoms'),
        moods: menstrualList(args.strings('moods'), MENSTRUAL_MOODS, 'moods'),
        flow: scalar('flow', MENSTRUAL_FLOW),
        discharge,
        sexDrive: scalar('sexDrive', MENSTRUAL_SEX_DRIVE),
        sexualActivity: scalar('sexualActivity', MENSTRUAL_SEXUAL_ACTIVITY),
        notes,
        ovulationDay: args.boolean('ovulationDay') ?? false,
        reportTimestamp: formatUtc(Date.now()),
      };
      const userProfilePk = await profileIdOf(context);
      if (userProfilePk !== undefined) payload.userProfilePk = userProfilePk;
      // _common.py:361 `_clean_menstrual_daily_log`: drop nulls and empty values except notes.
      const cleaned = Object.fromEntries(Object.entries(payload).filter(([key, value]) => present(value) && !(key !== 'notes' && (Array.isArray(value) || typeof value === 'string') && value.length === 0)));
      return context.call('update_menstrual_daily_log', { params: { date }, body: cleaned });
    },
  }),

  // womens_health.py:225 update_menstrual_calendar: replace confirmed period dates in a range.
  update_menstrual_calendar: define({
    arguments: {
      startDate: 'string YYYY-MM-DD, required. Start of the range being replaced.',
      endDate: 'string YYYY-MM-DD, required. End of the range.',
      cycleDatesLists: 'list of date lists, required. Each inner list is one period of consecutive YYYY-MM-DD days inside the range, e.g. [["2026-09-01","2026-09-02","2026-09-03"]].',
      todayCalendarDate: 'string YYYY-MM-DD, optional (default today).',
    },
    aliases: { periods: 'cycleDatesLists' },
    example: { startDate: '2026-09-01', endDate: '2026-09-30', cycleDatesLists: [['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04']] },
    notes: 'Full replacement inside the range: confirmed period days that are not listed are removed. Do not post predicted days.',
    async run(context, args) {
      const startDate = args.date('startDate', true);
      const endDate = args.date('endDate', true);
      if (startDate > endDate) throw new Error('startDate cannot be after endDate');
      const cycleDatesLists = periodGroups(args.value('cycleDatesLists'), 'cycleDatesLists');
      cycleDatesLists.forEach((group, index) => group.forEach((day, dayIndex) => {
        if (day < startDate || day > endDate) throw new Error(`cycleDatesLists[${index}][${dayIndex}] must be within startDate and endDate`);
      }));
      const payload: Json = {
        todayCalendarDate: args.date('todayCalendarDate') ?? await context.today(),
        startDate, endDate, reportTimestamp: formatUtc(Date.now()), cycleDatesLists, futureEditsByFE: true,
      };
      const userProfilePk = await profileIdOf(context);
      if (userProfilePk !== undefined) payload.userProfilePk = userProfilePk;
      return context.call('update_menstrual_calendar', { body: payload });
    },
  }),

  // womens_health.py:285 init_menstrual_cycle_setup: first-run setup.
  init_menstrual_cycle_setup: define({
    arguments: { ...PERIOD_ARGUMENTS },
    example: { periodStartDate: '2026-08-01', periodLength: 5, cycleLength: 28 },
    notes: 'First-run setup only; use update_menstrual_settings for tracking options.',
    async run(context, args) {
      const payload: Json = {
        periodStartDate: args.date('periodStartDate', true),
        periodLength: toPositiveInteger(args.value('periodLength'), 'periodLength'),
        cycleLength: toPositiveInteger(args.value('cycleLength'), 'cycleLength'),
        reportTimestamp: formatUtc(Date.now()),
      };
      const userProfilePk = await profileIdOf(context);
      if (userProfilePk !== undefined) payload.userProfilePk = userProfilePk;
      return context.call('init_menstrual_cycle_setup', { body: payload });
    },
  }),

  // womens_health.py:321 confirm_menstrual_period_start: POST to /menstrualcycle/{periodStartDate}.
  confirm_menstrual_period_start: define({
    arguments: { ...PERIOD_ARGUMENTS, predictedCycle: 'boolean, optional (default false). true converts a predicted cycle into a confirmed period.' },
    aliases: { date: 'periodStartDate' },
    example: { periodStartDate: '2026-09-08', periodLength: 4, cycleLength: 28, predictedCycle: true },
    notes: 'Pass the period and cycle lengths shown for that day rather than inventing new ones.',
    async run(context, args) {
      const periodStartDate = args.date('periodStartDate', true);
      const payload: Json = {
        periodStartDate,
        periodLength: toPositiveInteger(args.value('periodLength'), 'periodLength'),
        cycleLength: toPositiveInteger(args.value('cycleLength'), 'cycleLength'),
        predictedCycle: args.boolean('predictedCycle') ?? false,
        hasSpecifiedCycleLength: true,
        hasSpecifiedPeriodLength: true,
        reportTimestamp: formatUtc(Date.now()),
      };
      const userProfilePk = await profileIdOf(context);
      if (userProfilePk !== undefined) payload.userProfilePk = userProfilePk;
      return context.call('confirm_menstrual_period_start', { params: { date: periodStartDate }, body: payload });
    },
  }),

  // womens_health.py:358 update_menstrual_settings: merge into userMenstrualCycleSettings, reuse profile id.
  update_menstrual_settings: define({
    arguments: {
      settings: 'object, required unless the settings are passed as the body itself. userMenstrualCycleSettings keys to change, e.g. { "flowTracking": false }; other stored keys are kept.',
      userSettingsId: 'integer, optional. Settings record id (default the id from get_user_profile).',
    },
    open: true,
    example: { settings: { flowTracking: false } },
    async run(context, args) {
      const nested = args.object('settings');
      if (nested && Object.keys(args.rest).length) throw new Error('Pass the settings inside "settings" or as top-level keys, not both');
      const settings = nested ?? args.rest;
      if (!Object.keys(settings).length) throw new Error('settings must be a non-empty object');
      let id = args.id('userSettingsId');
      const profile = await context.call('get_user_profile');
      let current: Json = {};
      if (isRecord(profile)) {
        if (isRecord(profile.userMenstrualCycleSettings)) current = { ...profile.userMenstrualCycleSettings };
        if (id === undefined && typeof profile.id === 'number' && Number.isInteger(profile.id)) id = profile.id;
      }
      const body: Json = { userMenstrualCycleSettings: { ...current, ...settings } };
      if (id !== undefined) body.id = id;
      return context.call('update_menstrual_settings', { body });
    },
  }),

  // ------------------------------------------------------------------ golf (golf.py)

  // golf.py:58 get_golf_shot_data: commas -> dashes; any hole 10-18 means no filter (all holes).
  get_golf_shot_data: define({
    arguments: {
      scorecardId: 'integer, required. Scorecard ID from get_golf_summary.',
      holeNumbers: 'string or integer list, optional. Holes 1-18, e.g. "1,2,3" or [1, 2, 3]; omit for every hole. Garmin drops holes 10-18 from filtered queries, so any of those returns all holes.',
    },
    aliases: { 'hole-numbers': 'holeNumbers', holes: 'holeNumbers' },
    example: { scorecardId: 12345678, holeNumbers: '1,2,3' },
    async run(context, args) {
      const params: Json = { scorecardId: args.id('scorecardId', true) };
      const raw = args.value('holeNumbers');
      if (raw !== undefined) {
        const text = (Array.isArray(raw) ? raw.map(String).join(',') : typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '').replaceAll(' ', '');
        if (!/^([1-9]|1[0-8])([,-]([1-9]|1[0-8]))*$/.test(text)) throw new Error(`holeNumbers must be holes 1-18 separated by "," or "-", got: ${show(raw)}`);
        if (!(text.match(/\d+/g) ?? []).some((hole) => Number(hole) > 9)) params['hole-numbers'] = text.replaceAll(',', '-');
      }
      return context.call('get_golf_shot_data', { params });
    },
  }),
};

let installed = false;
export function installComposites(): void {
  if (installed) return;
  registerComposites(COMPOSITES);
  installed = true;
}
