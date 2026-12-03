import { z } from 'zod';
import { CATEGORIES, ENDPOINTS, type EndpointDefinition } from '../../garmin/catalog.js';
import { compositeFor } from '../../garmin/operations.js';
import type { Query } from '../../garmin/client.js';
import { installedNewerVersion } from '../../update/background.js';
import { Updater, type UpdateCheck } from '../../update/updater.js';
import { VERSION } from '../../version.js';
import type { ToolContext, ToolRegistrar } from '../context.js';

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const paramValues = z.record(z.string(), z.union([scalar, z.array(scalar), z.null()]));
const operationId = z.string().min(1).max(150).describe('Operation ID from garmin_find_operations, e.g. "get_daily_sleep"');
const params = paramValues.optional().describe('Path and query parameters by name, e.g. {"date":"2026-11-23"} or {"activityId":123}');
const body = z.unknown().optional().describe('Request body for operations that need one (see garmin_describe_operation)');
const fields = z.array(z.string().min(1).max(100)).max(50).optional().describe('Optional: only return these top-level keys of the result');

export function toolFor(effect: EndpointDefinition['effect'], download = false): string {
  if (download) return 'garmin_download';
  return effect === 'read' ? 'garmin_read' : effect === 'write' ? 'garmin_write' : 'garmin_delete';
}

function searchScore(definition: EndpointDefinition, terms: string[]): number {
  if (!terms.length) return 1;
  const id = definition.id.toLowerCase();
  const title = definition.title.toLowerCase();
  const haystack = `${id} ${title} ${definition.description.toLowerCase()} ${definition.category} ${definition.path.toLowerCase()}`;
  let score = 0;
  for (const term of terms) {
    if (!haystack.includes(term)) return 0;
    score += id.includes(term) ? 3 : title.includes(term) ? 2 : 1;
  }
  return score;
}

export function describeOperation(definition: EndpointDefinition) {
  const composite = compositeFor(definition.id);
  const parameterNames = [...new Set([...definition.pathParams.filter((name) => !['displayName', 'domain', 'userProfileNumber', 'userProfilePK'].includes(name)), ...Object.keys(definition.params)])];
  const parameters = Object.fromEntries(parameterNames.map((name) => {
    const query = definition.params[name];
    if (!query) return [name, 'required (path)'];
    const parts = [query.type, query.required && query.default === undefined ? 'required' : 'optional'];
    if (query.default === 'today') parts.push('defaults to today');
    else if (query.default === '{startDate}') parts.push('defaults to startDate');
    else if (query.default !== undefined && query.default !== null) parts.push(`default ${JSON.stringify(query.default)}`);
    if (query.description) parts.push(query.description);
    return [name, parts.join(', ')];
  }));
  const tool = toolFor(definition.effect, definition.download);
  const exampleParams = composite?.example ?? Object.fromEntries(parameterNames.slice(0, 4).map((name) => [name, /date|start|end/i.test(name) ? '2026-11-23' : /id$/i.test(name) ? 123456789 : '<value>']));
  return {
    id: definition.id,
    title: definition.title,
    category: definition.category,
    description: definition.description,
    effect: definition.effect,
    useTool: tool,
    ...(composite?.arguments ? { arguments: composite.arguments } : { parameters }),
    ...(definition.body && definition.body !== 'download' && !composite ? { body: definition.bodyDescription ?? definition.body } : {}),
    ...(definition.body === 'multipart' ? { upload: 'Pass filePath (a file on this computer) or fileBase64 + filename to garmin_upload_activity / garmin_write' } : {}),
    ...(definition.download ? { download: 'Saved to the Downloads/Garmin folder on this computer (or returned as base64 chunks when remote)' } : {}),
    notes: [composite?.notes, definition.notes].filter(Boolean).join(' ') || undefined,
    example: { tool, arguments: { operation: definition.id, ...(Object.keys(exampleParams).length ? { params: exampleParams } : {}) } },
    method: definition.method,
    path: definition.path,
  };
}

export function registerCoreTools(tool: ToolRegistrar, context: ToolContext): void {
  tool('garmin_status', {
    title: 'Garmin connection status',
    description: 'Check that Garmin is connected and what this server is allowed to do (read only, read & write, or full access including deletes). Call this first if another Garmin tool reports a sign-in or permission problem.',
    effect: 'read',
    requiresAccount: false,
    input: {},
  }, async () => {
    const [status, settings] = await Promise.all([context.account.status(), context.settings.load()]);
    // Never block on the network here: use the cached daily check and refresh it in the background.
    const update: UpdateCheck | null = await new Updater(context.paths).cached(24 * 60 * 60_000).catch(() => null);
    return {
      connected: status.connected,
      needsSignIn: !status.connected || status.needsReauth,
      account: status.account ? { name: status.account.fullName ?? status.account.displayName, displayName: status.account.displayName, region: status.account.region } : null,
      problem: status.reauthReason,
      permissions: settings.permissions,
      allowed: {
        read: true,
        createAndEdit: settings.permissions !== 'read',
        delete: settings.permissions === 'full',
      },
      serverVersion: VERSION,
      mode: context.mode === 'local' ? 'local (runs on this computer)' : 'remote (self-hosted server)',
      howToFix: !status.connected || status.needsReauth ? 'Open the Garmin Connect MCP app and sign in to Garmin (or run `garmin-connect-mcp login`).' : undefined,
      update: update?.available ? { available: true, latestVersion: update.latestVersion, howToUpdate: update.howToUpdate } : undefined,
      restartNeeded: installedNewerVersion() ? `Version ${installedNewerVersion()} is installed; quit and reopen the AI app to use it.` : undefined,
    };
  });

  tool('garmin_find_operations', {
    title: 'Find Garmin operations',
    description: `Search the catalog of ${ENDPOINTS.length} Garmin Connect operations (everything the Garmin Connect app can read or change: health, sleep, activities, workouts, training plans, calendar, gear, devices, courses, goals, badges, challenges, nutrition, women's health, golf and more). Use this when no dedicated tool fits, then call garmin_describe_operation for exact inputs. With no arguments it lists categories.`,
    effect: 'read',
    input: {
      search: z.string().max(120).optional().describe('Words to match, e.g. "body battery", "gear", "hydration"'),
      category: z.enum(CATEGORIES).optional(),
      effect: z.enum(['read', 'write', 'delete']).optional().describe('Only operations that read, write, or delete'),
      limit: z.number().int().min(1).max(100).default(40),
    },
    requiresAccount: false,
  }, async ({ search, category, effect, limit }) => {
    if (!search && !category && !effect) {
      return {
        totalOperations: ENDPOINTS.length,
        categories: CATEGORIES.map((name) => {
          const inCategory = ENDPOINTS.filter((definition) => definition.category === name);
          return { category: name, reads: inCategory.filter((definition) => definition.effect === 'read').length, writes: inCategory.filter((definition) => definition.effect !== 'read').length };
        }),
        next: 'Call again with search and/or category, then garmin_describe_operation for exact inputs.',
      };
    }
    const terms = (search ?? '').toLowerCase().split(/[\s,]+/).filter((term) => term.length > 1);
    const matches = ENDPOINTS
      .filter((definition) => (!category || definition.category === category) && (!effect || definition.effect === effect))
      .map((definition) => ({ definition, score: searchScore(definition, terms) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.definition.id.localeCompare(b.definition.id));
    return {
      count: matches.length,
      operations: matches.slice(0, limit).map(({ definition }) => ({ id: definition.id, title: definition.title, category: definition.category, effect: definition.effect, useTool: toolFor(definition.effect, definition.download) })),
      ...(matches.length > limit ? { more: matches.length - limit } : {}),
    };
  });

  tool('garmin_describe_operation', {
    title: 'Describe a Garmin operation',
    description: 'Get the exact parameters, body format, permission class and an example call for one operation ID before using garmin_read, garmin_write, garmin_delete or garmin_download.',
    effect: 'read',
    requiresAccount: false,
    input: { operation: operationId },
  }, async ({ operation }) => describeOperation(context.runner.definition(operation)));

  tool('garmin_read', {
    title: 'Read Garmin data',
    description: 'Run any read-only Garmin operation from the catalog (find IDs with garmin_find_operations). Never changes data.',
    effect: 'read',
    input: { operation: operationId, params, body, fields },
  }, async ({ operation, params: values, body: payload, fields: selected }) => {
    if (context.runner.definition(operation).download) throw new Error('This operation returns a file; use garmin_download');
    const result = await context.runner.run(operation, { ...(values ? { params: values } : {}), ...(payload !== undefined ? { body: payload } : {}), ...(selected ? { fields: selected } : {}) }, 'read');
    return result.data;
  });

  tool('garmin_write', {
    title: 'Create or change Garmin data',
    description: 'Run a Garmin operation that creates or edits data (for example add a calendar note, set a goal, add gear, update device settings). Prefer the dedicated tools (workouts, logging, activities) when they fit. Only do what the user asked for.',
    effect: 'write',
    input: { operation: operationId, params, body },
  }, async ({ operation, params: values, body: payload }) => {
    const result = await context.runner.run(operation, { ...(values ? { params: values } : {}), ...(payload !== undefined ? { body: payload } : {}) }, 'write');
    return result.data ?? { done: true, status: result.status };
  });

  tool('garmin_delete', {
    title: 'Delete Garmin data',
    description: 'Permanently delete something from Garmin Connect (an activity, workout, weigh-in, gear item, course, calendar event, ...). Deleted data cannot be recovered. Only call this when the user explicitly asked to delete that specific item.',
    effect: 'delete',
    input: { operation: operationId, params, body: body.describe('Only for deletes that need a body (see garmin_describe_operation)') },
  }, async ({ operation, params: values, body: payload }) => {
    const result = await context.runner.run(operation, { ...(values ? { params: values } : {}), ...(payload !== undefined ? { body: payload } : {}) }, 'delete');
    return result.data ?? { deleted: true, status: result.status };
  });

  tool('garmin_download', {
    title: 'Download a Garmin file',
    description: context.mode === 'local'
      ? 'Download an activity (FIT original zip, GPX, TCX, KML, CSV), workout FIT, course GPX/FIT, Health Snapshot or PDF report. The file is saved to Downloads/Garmin on this computer (or saveTo) and the path is returned.'
      : 'Download an activity (FIT original zip, GPX, TCX, KML, CSV), workout FIT, course GPX/FIT, Health Snapshot or PDF report as base64 chunks. Repeat with nextOffset until it is null.',
    effect: 'read',
    input: {
      operation: operationId.describe('A download operation, e.g. "download_activity.gpx", "download_activity.original", "download_workout", "download_course"'),
      params,
      ...(context.mode === 'local'
        ? { saveTo: z.string().max(1000).optional().describe('Optional folder or file path; defaults to Downloads/Garmin') }
        : {
          offset: z.number().int().min(0).default(0),
          maxBytes: z.number().int().min(1024).max(96 * 1024).default(64 * 1024),
        }),
    },
  }, async (args) => {
    const values = args as { operation: string; params?: Record<string, unknown>; saveTo?: string; offset?: number; maxBytes?: number };
    if (!context.runner.definition(values.operation).download) throw new Error('This operation does not return a file; use garmin_read');
    const result = await context.runner.run(values.operation, {
      ...(values.params ? { params: values.params } : {}),
      ...(values.saveTo ? { saveTo: values.saveTo } : {}),
      ...(values.offset !== undefined ? { offset: values.offset } : {}),
      ...(values.maxBytes !== undefined ? { maxBytes: values.maxBytes } : {}),
    }, 'read');
    return result.download;
  });

  tool('garmin_upload_activity', {
    title: 'Upload an activity file',
    description: context.mode === 'local'
      ? 'Upload a FIT, GPX or TCX activity file from this computer to Garmin Connect. Use mode "import" to mark it as an imported activity (as the Garmin Connect app does).'
      : 'Upload a FIT, GPX or TCX activity file (base64) to Garmin Connect.',
    effect: 'write',
    additive: true,
    input: {
      ...(context.mode === 'local' ? { filePath: z.string().min(1).max(1000).optional().describe('Path to the file on this computer, e.g. ~/Downloads/run.fit') } : {}),
      fileBase64: z.string().max(36_000_000).optional().describe('File contents as base64 (alternative to filePath)'),
      filename: z.string().max(128).optional().describe('File name including extension when sending base64, e.g. "ride.fit"'),
      mode: z.enum(['upload', 'import']).default('upload'),
    },
  }, async (args) => {
    const values = args as { filePath?: string; fileBase64?: string; filename?: string; mode: 'upload' | 'import' };
    const file = await context.runner.uploadFile(values);
    const extension = file.filename.split('.').pop()?.toLowerCase() ?? 'fit';
    const result = await context.runner.run(values.mode === 'import' ? 'import_activity' : 'upload_activity', {
      fileBase64: file.bytes.toString('base64'),
      filename: file.filename,
      ...(values.mode === 'import' ? { params: { extension } } : {}),
    }, 'write');
    return result.data ?? { uploaded: true, filename: file.filename };
  });
}

/** Advanced escape hatch, registered only when enabled in settings. */
export function registerRawTool(tool: ToolRegistrar, context: ToolContext): void {
  tool('garmin_api_request', {
    title: 'Raw Garmin API request (advanced)',
    description: 'Call a Garmin Connect API path that is not in the catalog. Only Garmin API hosts are allowed. Prefer catalog operations. GET is treated as read; other methods need write permission (DELETE needs full access).',
    effect: 'read',
    input: {
      method: z.enum(['GET', 'POST', 'PUT', 'DELETE']).default('GET'),
      path: z.string().min(1).max(2000).describe('Absolute API path such as /wellness-service/wellness/dailyStress/2026-11-23'),
      query: paramValues.optional(),
      body,
    },
  }, async ({ method, path, query, body: payload }) => {
    if (method !== 'GET') await context.runner.assertAllowed(method === 'DELETE' ? 'delete' : 'write');
    let resolved = path;
    if (resolved.includes('{displayName}')) resolved = resolved.replaceAll('{displayName}', encodeURIComponent(await context.client.displayName()));
    if (resolved.includes('{date}')) resolved = resolved.replaceAll('{date}', await context.client.today());
    const response = await context.client.request({ method, path: resolved, ...(query ? { query: query as Query } : {}), ...(payload !== undefined ? { body: payload } : {}) });
    const text = response.buffer.toString('utf8');
    let data: unknown = text;
    try { data = text ? JSON.parse(text) : null; } catch { /* keep text */ }
    return { status: response.status, contentType: response.contentType, data };
  });
}
