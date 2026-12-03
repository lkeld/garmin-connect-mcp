import { readFile, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import type { AppPaths } from '../platform/paths.js';
import { writeFileAtomic, ensurePrivateDir } from '../platform/files.js';
import type { PermissionLevel, SettingsStore } from '../settings.js';
import { ENDPOINT_MAP, type Effect, type EndpointDefinition, type QueryParameterDefinition } from './catalog.js';
import { GarminApiError, type GarminClient, type GarminRequest, type GarminResponse, type Query, type QueryValue } from './client.js';
import { validateGarminGraphql } from './graphql.js';
import { domainFor } from './upstream.js';

export type OperationInput = {
  /** Path and query parameters together; the runner routes each name to the right place. */
  params?: Record<string, unknown>;
  pathParams?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  /** Select top-level keys from an object response. */
  fields?: string[];
  /** Downloads (local mode): directory or file path to save to. */
  saveTo?: string;
  /** Downloads (remote mode): base64 chunking. */
  offset?: number;
  maxBytes?: number;
  /** Uploads: a local file path (local mode) or base64 content. */
  filePath?: string;
  fileBase64?: string;
  filename?: string;
};

export type DownloadResult =
  | { savedTo: string; bytes: number; contentType: string }
  | { contentType: string; filename?: string; totalBytes: number; offset: number; nextOffset: number | null; base64: string };

export type OperationResult = {
  operation: string;
  status: number;
  data?: unknown;
  download?: DownloadResult;
};

export type RunnerMode = 'local' | 'remote';

/** Context passed to composite operations (multi-request or body-shaping logic). */
export interface CompositeContext {
  readonly definition: EndpointDefinition;
  readonly client: GarminClient;
  /** Merged params and object body for this call. */
  readonly args: Record<string, unknown>;
  readonly input: OperationInput;
  readonly mode: RunnerMode;
  /** Perform another catalog operation's single request (no composite logic, no permission check) and parse JSON. */
  call(operation: string, input?: OperationInput): Promise<unknown>;
  /** Same as call() but returns the raw response. */
  send(operation: string, input?: OperationInput): Promise<GarminResponse>;
  /** Today's date in the user's Garmin timezone. */
  today(): Promise<string>;
  timeZone(): Promise<string>;
}

export type CompositeHandler = (context: CompositeContext) => Promise<unknown>;

/** Describes the friendly arguments a composite accepts (for garmin_describe_operation). */
export type CompositeSpec = {
  handler: CompositeHandler;
  /** Human/AI readable argument documentation, e.g. { weight: "number (required)", unit: "kg|lb (default kg)" }. */
  arguments?: Record<string, string>;
  example?: Record<string, unknown>;
  notes?: string;
};

let compositeRegistry: Readonly<Record<string, CompositeSpec>> = {};

/** Registered by src/garmin/composites.ts at startup. */
export function registerComposites(specs: Readonly<Record<string, CompositeSpec>>): void {
  for (const id of Object.keys(specs)) {
    if (!ENDPOINT_MAP[id] && !id.startsWith('x_')) throw new Error(`Composite registered for unknown operation ${id}`);
  }
  compositeRegistry = Object.freeze({ ...compositeRegistry, ...specs });
}

export function compositeFor(id: string): CompositeSpec | undefined {
  return compositeRegistry[id];
}

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export function shiftDate(date: string, days: number): string {
  if (!datePattern.test(date)) throw new Error('Dates must use YYYY-MM-DD');
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new Error(`Invalid calendar date ${date}`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function normalizeParameter(value: unknown, definition: QueryParameterDefinition, name: string): QueryValue {
  if (value === null || value === undefined) return undefined;
  switch (definition.type) {
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === 'false') return value === 'true';
      if (value === 1 || value === 0) return value === 1;
      throw new Error(`${name} must be true or false`);
    case 'integer': {
      const parsed = typeof value === 'number' ? value : Number(value);
      if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must be a whole number`);
      return parsed;
    }
    case 'number': {
      const parsed = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(parsed)) throw new Error(`${name} must be a number`);
      return parsed;
    }
    case 'date':
      if (typeof value !== 'string' || !datePattern.test(value)) throw new Error(`${name} must use YYYY-MM-DD`);
      shiftDate(value, 0);
      return value;
    case 'string[]':
    case 'integer[]': {
      const values = Array.isArray(value) ? value : typeof value === 'string' && value.includes(',') ? value.split(',').map((part) => part.trim()) : [value];
      if (definition.type === 'string[]') {
        if (values.some((entry) => !['string', 'number'].includes(typeof entry))) throw new Error(`${name} must be a list of strings`);
        return values.map(String);
      }
      return values.map((entry) => {
        const parsed = Number(entry);
        if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must contain whole numbers`);
        return parsed;
      });
    }
    default:
      if (!['string', 'number', 'boolean'].includes(typeof value)) throw new Error(`${name} must be a single value`);
      return String(value);
  }
}

export function permissionAllows(level: PermissionLevel, effect: Effect): boolean {
  if (effect === 'read') return true;
  if (effect === 'write') return level === 'write' || level === 'full';
  return level === 'full';
}

export function permissionMessage(effect: Effect): string {
  return effect === 'delete'
    ? 'Deleting Garmin data is turned off. To allow it, open the Garmin Connect MCP app and set Permissions to "Full access" (or run `garmin-connect-mcp config set permissions full`). Ask the user before enabling it.'
    : 'Changing Garmin data is turned off (read-only mode). To allow it, open the Garmin Connect MCP app and set Permissions to "Read & write" (or run `garmin-connect-mcp config set permissions write`). Ask the user before enabling it.';
}

export class PermissionError extends Error {
  constructor(readonly effect: Effect, reason?: string) {
    super(reason
      ? `${reason} That needs "Full access". Ask the user before enabling it: open the Garmin Connect MCP app and set Permissions to "Full access" (or run \`garmin-connect-mcp config set permissions full\`).`
      : permissionMessage(effect));
    this.name = 'PermissionError';
  }
}

/** Extra request headers some operations need (from Garmin's web app). */
const OPERATION_HEADERS: Readonly<Record<string, Record<string, string>>> = {
  update_golf_scorecard: { 'Content-Type': 'application/json-patch+json', 'json-response-body': 'false' },
  update_golf_hole_shots: { 'json-response-body': 'true', 'image-size': 'IMG_730X730' },
};

const IMAGE_UPLOADS = new Set(['upload_activity_image', 'upload_nutrition_photo']);
const HIGH_IMPACT_WRITES: Readonly<Record<string, string>> = {
  set_bulk_activity_privacy: 'This changes the privacy of every matching past activity at once.',
};

function items(value: unknown, key: string): Record<string, unknown>[] {
  const list = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return Array.isArray(list) ? list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
}

/** Writes whose body makes them remove data are treated as deletes for permission purposes. */
export function escalation(definition: EndpointDefinition, input: OperationInput): string | null {
  if (definition.effect !== 'write') return null;
  if (HIGH_IMPACT_WRITES[definition.id]) return HIGH_IMPACT_WRITES[definition.id] as string;
  const body = { ...asRecord(input.params), ...asRecord(input.body) };
  const deleting = (list: Record<string, unknown>[]) => list.some((item) => String(item.action ?? '').toUpperCase() === 'DELETE');
  if (definition.id === 'log_food' && deleting(items(body, 'foodLogItems'))) return 'This removes logged food.';
  if (definition.id === 'quick_add_food' && deleting(items(body, 'quickAddItems'))) return 'This removes logged food.';
  if (definition.id === 'save_pending_activity' && String(body.status ?? '').toUpperCase() === 'REJECTED') return 'This discards the pending activity.';
  if (definition.id === 'update_nutrition_meals' && body.handleFutureLoggedFoodDeletion === true) return 'This can delete food logged in removed meals.';
  return null;
}

const PASS_THROUGH_QUERY = new Set(['search_activities', 'search_training_plans']);
const UPLOAD_EXTENSIONS = new Set(['.fit', '.gpx', '.tcx', '.kml', '.csv', '.zip']);

export class OperationRunner {
  constructor(
    private readonly client: GarminClient,
    private readonly settings: SettingsStore,
    private readonly options: { mode: RunnerMode; paths: AppPaths },
  ) {}

  definition(id: string): EndpointDefinition {
    const definition = ENDPOINT_MAP[id];
    if (!definition) throw new Error(`Unknown operation "${id}". Use garmin_find_operations to search the catalog.`);
    return definition;
  }

  async assertAllowed(effect: Effect): Promise<void> {
    const { permissions } = await this.settings.load();
    if (!permissionAllows(permissions, effect)) throw new PermissionError(effect);
  }

  /** Run a catalog operation with permission checks and composite logic. */
  async run(id: string, input: OperationInput = {}, expectedEffect?: Effect): Promise<OperationResult> {
    const definition = this.definition(id);
    if (expectedEffect && definition.effect !== expectedEffect) {
      const tool = definition.effect === 'read' ? 'garmin_read' : definition.effect === 'write' ? 'garmin_write' : 'garmin_delete';
      throw new Error(`${id} is a ${definition.effect} operation; call it with ${tool}.`);
    }
    await this.assertAllowed(definition.effect);
    const reason = escalation(definition, input);
    if (reason) {
      const { permissions } = await this.settings.load();
      if (!permissionAllows(permissions, 'delete')) throw new PermissionError('delete', reason);
    }
    const composite = compositeFor(id);
    if (composite) {
      const data = await composite.handler(this.compositeContext(definition, input));
      return { operation: id, status: 200, data: selectFields(data, input.fields) };
    }
    const response = await this.send(definition, input);
    return this.toResult(definition, response, input);
  }

  private compositeContext(definition: EndpointDefinition, input: OperationInput): CompositeContext {
    return {
      definition,
      client: this.client,
      // Explicit params win over anything pasted into the body (so a copied object cannot retarget an ID).
      args: { ...asRecord(input.body), ...asRecord(input.query), ...asRecord(input.pathParams), ...asRecord(input.params) },
      input,
      mode: this.options.mode,
      call: async (operation, subInput = {}) => parseBody(await this.send(this.definition(operation), subInput)),
      send: async (operation, subInput = {}) => this.send(this.definition(operation), subInput),
      today: () => this.client.today(),
      timeZone: () => this.client.timeZone(),
    };
  }

  /** Split merged params into path and query values according to the definition. */
  private split(definition: EndpointDefinition, input: OperationInput): { path: Record<string, unknown>; query: Record<string, unknown> } {
    const path: Record<string, unknown> = { ...asRecord(input.pathParams) };
    const query: Record<string, unknown> = { ...asRecord(input.query) };
    const pathNames = new Set([...definition.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1] as string));
    for (const [key, value] of Object.entries(asRecord(input.params))) {
      if (pathNames.has(key) || definition.pathParams.includes(key) || (definition.id === 'request_reload' && key === 'deviceId')) path[key] = value;
      else query[key] = value;
    }
    return { path, query };
  }

  async send(definition: EndpointDefinition, input: OperationInput): Promise<GarminResponse> {
    const { path: pathValues, query: queryValues } = this.split(definition, input);
    const path = await this.path(definition, pathValues);
    const query = await this.query(definition, queryValues);
    const body = await this.requestBody(definition, input, pathValues);
    const headers = { ...(body.headers ?? {}), ...(OPERATION_HEADERS[definition.id] ?? {}) };
    return this.client.request({ method: definition.method, path, query, ...body, ...(Object.keys(headers).length ? { headers } : {}) });
  }

  private async query(definition: EndpointDefinition, supplied: Record<string, unknown>): Promise<Query> {
    const query: Query = {};
    const passThrough = PASS_THROUGH_QUERY.has(definition.id);
    for (const key of Object.keys(supplied)) {
      if (!passThrough && !definition.params[key]) {
        const known = Object.keys(definition.params);
        throw new Error(`Unknown parameter "${key}" for ${definition.id}.${known.length ? ` Accepted: ${known.join(', ')}.` : ' It takes no query parameters.'}`);
      }
      if (passThrough && !definition.params[key] && !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)) throw new Error(`Invalid filter name "${key}"`);
    }
    const names = new Set([...Object.keys(definition.params), ...(passThrough ? Object.keys(supplied) : [])]);
    for (const name of names) {
      const parameter = definition.params[name] ?? { type: 'unknown', required: false };
      let value = Object.hasOwn(supplied, name) ? supplied[name] : parameter.default;
      if (value === 'today') value = await this.client.today();
      if (value === '{startDate}') value = query.startDate ?? supplied.startDate;
      if (value === null || value === undefined) {
        if (parameter.required && parameter.default === undefined) throw new Error(`Missing required parameter "${name}" for ${definition.id}`);
        continue;
      }
      query[name] = normalizeParameter(value, parameter, name);
    }
    return query;
  }

  private async path(definition: EndpointDefinition, supplied: Record<string, unknown>): Promise<string> {
    const values: Record<string, unknown> = { ...supplied };
    values.domain = domainFor(await this.client.region());
    if (definition.path.includes('{displayName}')) values.displayName = await this.client.displayName();
    if (definition.path.includes('{userProfileNumber}') || definition.path.includes('{userProfilePK}')) {
      const profile = await this.client.profile();
      values.userProfileNumber = profile.profileId;
      values.userProfilePK = profile.profileId;
    }
    const notes = definition.notes;
    if (definition.path.includes('{date}') && values.date === undefined && /defaults? to today/i.test(notes)) values.date = await this.client.today();
    if (definition.path.includes('{end}') && values.end === undefined && /end defaults? to today/i.test(notes)) values.end = await this.client.today();
    if (values.weeks === undefined && /weeks defaults? to 52/i.test(notes)) values.weeks = 52;
    if (values.months === undefined && /months defaults? to 12/i.test(notes)) values.months = 12;
    if (values.days === undefined && /days defaults? to 7/i.test(notes)) values.days = 7;
    if (values.cycles === undefined && definition.path.includes('{cycles}')) values.cycles = 6;
    if (values.firstDayOfWeek === undefined && definition.path.includes('{firstDayOfWeek}')) values.firstDayOfWeek = 1;
    if (definition.id === 'get_calendar_week') {
      const date = String(values.date ?? await this.client.today());
      shiftDate(date, 0);
      values.year = Number(date.slice(0, 4));
      values.month = Number(date.slice(5, 7)) - 1;
      values.day = Number(date.slice(8, 10));
    }
    if ((definition.id === 'get_scheduled_workouts' || definition.id === 'get_next_scheduled_workout') && values.month !== undefined) {
      const month = Number(values.month);
      if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error('month must be 1-12');
      values.month = month - 1;
    }
    if (['get_weekly_weight', 'get_weekly_blood_pressure'].includes(definition.id)) {
      const end = String(values.end ?? await this.client.today());
      values.end = end;
      values.start = shiftDate(end, -363);
    }
    if (definition.id === 'set_daily_goal' && typeof values.goalType === 'string' && values.goalType !== 'WEIGHT_GRAMS') {
      values.goalType = values.goalType.toLowerCase().replaceAll('_', '-');
    }
    let path = definition.path;
    if (definition.id === 'request_reload' && values.deviceId !== undefined && values.deviceId !== null && values.deviceId !== '') {
      path = `${path}/{deviceId}`;
    }
    return path.replace(/\{([A-Za-z][A-Za-z0-9_-]*)\}/g, (_match, name: string) => {
      const value = values[name];
      if (value === undefined || value === null || value === '') throw new Error(`Missing required parameter "${name}" for ${definition.id}`);
      if (['date', 'start', 'end', 'startDate', 'endDate'].includes(name) && datePattern.test(String(value))) shiftDate(String(value), 0);
      return name === 'domain' ? String(value) : encodeURIComponent(String(value));
    });
  }

  private async requestBody(definition: EndpointDefinition, input: OperationInput, pathValues: Record<string, unknown>): Promise<Pick<GarminRequest, 'body' | 'rawBody' | 'formData' | 'headers'>> {
    if (definition.id === 'query_garmin_graphql') {
      const body = asRecord(input.body);
      if (typeof body.query !== 'string') throw new Error('GraphQL body must include a query string');
      validateGarminGraphql(body.query);
      return { body };
    }
    if (definition.body === 'json') {
      let body = input.body ?? {};
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { throw new Error(`${definition.id} needs a JSON object or array body`); }
      }
      if (definition.id === 'update_user_settings') {
        const existing = asRecord(parseBody(await this.client.request({ path: '/userprofile-service/userprofile/user-settings' })));
        const updates = asRecord(body);
        const merged: Record<string, unknown> = { ...existing, ...updates };
        if (existing.userData && updates.userData) merged.userData = { ...asRecord(existing.userData), ...asRecord(updates.userData) };
        body = merged;
      }
      if (definition.id === 'reschedule_workout') {
        const scheduleId = pathValues.scheduledWorkoutId;
        if (scheduleId === undefined) throw new Error('scheduledWorkoutId is required');
        const current = asRecord(parseBody(await this.client.request({ path: `/workout-service/schedule/${encodeURIComponent(String(scheduleId))}` })));
        const workout = asRecord(current.workout);
        body = { ...current, ...asRecord(body), ...(workout.workoutId !== undefined ? { workout: { workoutId: workout.workoutId } } : {}) };
      }
      return { body };
    }
    if (definition.body === 'text') {
      if (typeof input.body !== 'string' && typeof input.body !== 'number') throw new Error(`${definition.id} needs a text body`);
      return { rawBody: String(input.body), headers: { 'Content-Type': 'text/plain; charset=utf-8' } };
    }
    if (definition.body === 'form') {
      const entries = Object.entries(asRecord(input.body)).map(([key, value]): [string, string] => [key, String(value)]);
      return { rawBody: new URLSearchParams(entries).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
    }
    if (definition.body === 'multipart') {
      const file = await this.uploadFile(input, IMAGE_UPLOADS.has(definition.id) ? 'image' : 'activity');
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.contentType }), file.filename);
      const headers: Record<string, string> = definition.id === 'import_activity' ? { NK: 'NT' } : {};
      return { formData: form, headers };
    }
    return {};
  }

  /** Read an upload from a local path (local mode only) or base64 content. */
  async uploadFile(input: OperationInput, kind: 'activity' | 'image' = 'activity'): Promise<{ bytes: Buffer; filename: string; contentType: string }> {
    const args = { ...asRecord(input.params), ...asRecord(input.body), ...input };
    const filePath = typeof args.filePath === 'string' ? args.filePath : undefined;
    const base64 = typeof args.fileBase64 === 'string' ? args.fileBase64 : undefined;
    let bytes: Buffer;
    let filename = typeof args.filename === 'string' ? args.filename : undefined;
    if (filePath) {
      if (this.options.mode !== 'local') throw new Error('filePath uploads are only available when the server runs on your computer; send fileBase64 instead');
      const full = resolve(filePath.replace(/^~(?=$|[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? '~'));
      const info = await stat(full).catch(() => null);
      if (!info?.isFile()) throw new Error(`File not found: ${filePath}`);
      if (info.size > 25 * 1024 * 1024) throw new Error('Uploads are limited to 25 MiB');
      bytes = await readFile(full);
      filename ??= basename(full);
    } else if (base64) {
      if (!/^[A-Za-z0-9+/\s]*={0,2}$/.test(base64)) throw new Error('fileBase64 is not valid base64');
      bytes = Buffer.from(base64, 'base64');
    } else {
      throw new Error('Provide filePath (a file on this computer) or fileBase64');
    }
    if (bytes.length === 0 || bytes.length > 25 * 1024 * 1024) throw new Error('Uploads must be between 1 byte and 25 MiB');
    const fallback = kind === 'image' ? 'photo.jpg' : 'upload.fit';
    filename = (filename ?? fallback).split(/[\\/]/).pop()?.replace(/[\r\n"]/g, '').slice(0, 128) || fallback;
    const extension = extname(filename).toLowerCase();
    if (kind === 'image') {
      const types: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
      if (!types[extension]) throw new Error('Upload a .jpg, .jpeg or .png image');
      return { bytes, filename, contentType: types[extension] as string };
    }
    if (!UPLOAD_EXTENSIONS.has(extension)) throw new Error('Upload a .fit, .gpx, .tcx, .kml, .csv or .zip file');
    return { bytes, filename, contentType: 'application/octet-stream' };
  }

  private async toResult(definition: EndpointDefinition, response: GarminResponse, input: OperationInput): Promise<OperationResult> {
    if (definition.download || /application\/(octet-stream|zip|pdf|vnd\.garmin|gpx|vnd\.google-earth)/i.test(response.contentType)) {
      return { operation: definition.id, status: response.status, download: await this.download(definition, response, input) };
    }
    return { operation: definition.id, status: response.status, data: selectFields(parseBody(response), input.fields) };
  }

  private async download(definition: EndpointDefinition, response: GarminResponse, input: OperationInput): Promise<DownloadResult> {
    if (this.options.mode === 'local' && input.offset === undefined) {
      const settings = await this.settings.load();
      const directory = settings.downloadsDir ?? this.options.paths.downloadsDir;
      const suggested = response.filename ?? defaultFilename(definition, input, response.contentType);
      let target: string;
      if (input.saveTo) {
        const expanded = input.saveTo.replace(/^~(?=$|[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? '~');
        const absolute = isAbsolute(expanded) ? expanded : join(directory, expanded);
        const info = await stat(absolute).catch(() => null);
        target = info?.isDirectory() ? join(absolute, suggested) : absolute;
      } else {
        target = join(directory, suggested);
      }
      await ensurePrivateDir(resolve(target, '..'));
      await writeFileAtomic(target, response.buffer, 0o644);
      return { savedTo: target, bytes: response.buffer.length, contentType: response.contentType };
    }
    const settings = await this.settings.load();
    const offset = Math.max(0, Math.floor(input.offset ?? 0));
    const maximum = Math.min(96 * 1024, Math.floor((settings.maxResponseChars - 4000) * 3 / 4), Math.max(1024, Math.floor(input.maxBytes ?? 64 * 1024)));
    const total = response.buffer.length;
    if (offset > total) throw new Error(`offset ${offset} is beyond the end of the ${total}-byte file`);
    const end = Math.min(total, offset + maximum);
    return {
      contentType: response.contentType,
      ...(response.filename ? { filename: response.filename } : {}),
      totalBytes: total,
      offset,
      nextOffset: end < total ? end : null,
      base64: response.buffer.subarray(offset, end).toString('base64'),
    };
  }
}

export function parseBody(response: GarminResponse): unknown {
  if (response.buffer.length === 0) return null;
  const text = response.buffer.toString('utf8');
  try { return JSON.parse(text); } catch { return text; }
}

export function selectFields(data: unknown, fields?: string[]): unknown {
  if (!fields?.length) return data;
  if (Array.isArray(data)) return data.map((item) => selectFields(item, fields));
  if (!data || typeof data !== 'object') return data;
  return Object.fromEntries(fields.map((field) => [field, (data as Record<string, unknown>)[field]]).filter(([, value]) => value !== undefined));
}

function defaultFilename(definition: EndpointDefinition, input: OperationInput, contentType: string): string {
  const args = { ...asRecord(input.pathParams), ...asRecord(input.params) };
  const id = String(args.activityId ?? args.workoutId ?? args.courseId ?? args.reportId ?? args.snapshotId ?? args.sessionId ?? 'garmin');
  const variant = definition.id.split('.')[1];
  const extension = variant === 'original' ? 'zip'
    : variant ?? (/pdf/i.test(contentType) ? 'pdf' : /zip/i.test(contentType) ? 'zip' : /gpx/i.test(definition.path) ? 'gpx'
      : /fit/i.test(definition.path) ? 'fit' : /tcx/i.test(definition.path) ? 'tcx' : 'bin');
  const kind = definition.id.replace(/^download_/, '').split('.')[0];
  return `${kind}-${id}.${extension}`.replace(/[^A-Za-z0-9._-]/g, '_');
}

export { GarminApiError };
