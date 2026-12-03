import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { regionSchema } from './garmin/types.js';
import { readJsonFile, writeJsonFile } from './platform/files.js';
import type { AppPaths } from './platform/paths.js';
import { SECRET_STORE_KINDS } from './platform/secrets.js';

/**
 * What the AI may do with the Garmin account:
 * - read:  view data only
 * - write: also create and change things (workouts, schedules, logs, activity edits)
 * - full:  also delete things (activities, workouts, weigh-ins, gear, ...)
 */
export const PERMISSION_LEVELS = ['read', 'write', 'full'] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];
export const DEFAULT_PERMISSION_LEVEL: PermissionLevel = 'write';

const settingFields = {
  permissions: z.enum(PERMISSION_LEVELS),
  region: regionSchema,
  /** Which credential store holds the token-encryption key (set at sign-in). */
  secretStore: z.enum(SECRET_STORE_KINDS).nullable(),
  maxResponseChars: z.number().int().min(10_000).max(400_000),
  /** Advanced: allow arbitrary Garmin API paths through garmin_api_request. */
  rawApi: z.boolean(),
  downloadsDir: z.string().min(1).nullable(),
  onboardingCompleted: z.boolean(),
};

const settingsSchema = z.object({
  version: z.literal(1).default(1),
  permissions: settingFields.permissions.default(DEFAULT_PERMISSION_LEVEL),
  region: settingFields.region.default('global'),
  secretStore: settingFields.secretStore.default(null),
  // 40k characters fits every popular client (Jan truncates at 40k; Claude Code warns near 10k tokens).
  maxResponseChars: settingFields.maxResponseChars.default(40_000),
  rawApi: settingFields.rawApi.default(false),
  downloadsDir: settingFields.downloadsDir.default(null),
  onboardingCompleted: settingFields.onboardingCompleted.default(false),
});

export type Settings = z.infer<typeof settingsSchema>;
export type SettingsPatch = Partial<Omit<Settings, 'version'>>;
/** Patches must not carry defaults (Zod 4 applies defaults inside .partial()). */
export const settingsPatchSchema = z.object(settingFields).partial().strict();

function envOverrides(env: NodeJS.ProcessEnv): SettingsPatch {
  const patch: SettingsPatch = {};
  const permissions = env.GARMIN_MCP_PERMISSIONS?.trim().toLowerCase();
  if (permissions) {
    const aliases: Record<string, PermissionLevel> = { 'read-only': 'read', readonly: 'read', 'read-write': 'write', readwrite: 'write', all: 'full' };
    const resolved = aliases[permissions] ?? permissions;
    if ((PERMISSION_LEVELS as readonly string[]).includes(resolved)) patch.permissions = resolved as PermissionLevel;
    else throw new Error(`GARMIN_MCP_PERMISSIONS must be one of ${PERMISSION_LEVELS.join(', ')}`);
  }
  const region = env.GARMIN_MCP_REGION?.trim().toLowerCase();
  if (region) patch.region = regionSchema.parse(region === 'cn' ? 'china' : region);
  const maxChars = env.GARMIN_MCP_MAX_RESPONSE_CHARS?.trim();
  if (maxChars) patch.maxResponseChars = Number(maxChars);
  const raw = env.GARMIN_MCP_RAW_API?.trim().toLowerCase();
  if (raw) patch.rawApi = ['1', 'true', 'yes', 'on'].includes(raw);
  return patch;
}

/** Non-secret preferences in settings.json, plus environment overrides for technical setups. */
export class SettingsStore {
  private cache: { mtimeMs: number; value: Settings } | null = null;

  constructor(private readonly paths: AppPaths, private readonly env: NodeJS.ProcessEnv = process.env) {}

  /** Stored settings without environment overrides. */
  async stored(): Promise<Settings> {
    let mtimeMs = -1;
    try { mtimeMs = (await stat(this.paths.settingsFile)).mtimeMs; } catch { /* defaults */ }
    if (this.cache && this.cache.mtimeMs === mtimeMs) return this.cache.value;
    const raw = (await readJsonFile<Record<string, unknown>>(this.paths.settingsFile)) ?? {};
    const parsed = settingsSchema.safeParse(raw);
    const value = parsed.success ? parsed.data : settingsSchema.parse({});
    this.cache = { mtimeMs, value };
    return value;
  }

  /** Effective settings (stored values with environment overrides applied). */
  async load(): Promise<Settings> {
    const stored = await this.stored();
    return settingsSchema.parse({ ...stored, ...envOverrides(this.env) });
  }

  overriddenKeys(): (keyof Settings)[] {
    return Object.keys(envOverrides(this.env)) as (keyof Settings)[];
  }

  async update(patch: SettingsPatch): Promise<Settings> {
    const validPatch = settingsPatchSchema.parse(patch);
    const next = settingsSchema.parse({ ...(await this.stored()), ...validPatch });
    await writeJsonFile(this.paths.settingsFile, next);
    this.cache = null;
    return this.load();
  }
}
