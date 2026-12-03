/**
 * Shared types, categories and helper constructors for the Garmin Connect
 * endpoint catalog (`catalog.ts` holds the definitions mapped from
 * python-garminconnect, `catalog-extended.ts` the later additions).
 *
 * Paths are relative to the region's connectapi origin unless absolute. The
 * runtime substitutes and percent-encodes every `{pathParam}` (including
 * `{displayName}`, `{userProfilePK}` and `{userProfileNumber}`, which are
 * always the signed-in user's own values), supplies today in the user's Garmin
 * timezone for a `defaulted("date", "today")` value, copies `{startDate}` when
 * that sentinel is used, repeats array query parameters, and serializes
 * booleans in lowercase. `{domain}` is `garmin.com` for `global` and
 * `garmin.cn` for `china`.
 */

export type Region = "global" | "china";
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type BodyType = "json" | "text" | "form" | "multipart" | "download";
export type QueryType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "date"
  | "datetime"
  | "string[]"
  | "integer[]"
  | "unknown";
export type QueryDefault =
  | string
  | number
  | boolean
  | null
  | readonly (string | number)[];
/**
 * Where the request shape comes from:
 * - yes / yes-empty / no: live result recorded by the reference library (yes-empty: answered, but empty)
 * - not-documented: implemented in a maintained library without a recorded live result
 * - web-app: seen only in Garmin Connect's own web-app code; not yet live-tested
 */
export type VerificationStatus = "yes" | "yes-empty" | "no" | "not-documented" | "web-app";
/**
 * Permission class used by the server:
 * - read: never changes Garmin data
 * - write: creates or edits data (including reversible removals such as unscheduling)
 * - delete: permanently deletes user data; requires the "full" permission level
 */
export type Effect = "read" | "write" | "delete";

export const CATEGORIES = [
  "profile",
  "social",
  "activities",
  "segments",
  "health",
  "metrics",
  "body",
  "achievements",
  "challenges",
  "gear",
  "devices",
  "workouts",
  "training",
  "calendar",
  "courses",
  "reports",
  "womens-health",
  "golf",
  "nutrition",
  "graphql",
] as const;

export type Category = (typeof CATEGORIES)[number];

export interface QueryParameterDefinition {
  type: QueryType;
  required: boolean;
  /** `null` means omitted when the Python argument is None. */
  default?: QueryDefault;
  description?: string;
}

export interface EndpointDefinition {
  /** Python method name, or `<method>.<variant>` for a distinct request variant. */
  id: string;
  title: string;
  category: Category;
  description: string;
  method: HttpMethod;
  path: string;
  params: Readonly<Record<string, QueryParameterDefinition>>;
  pathParams: readonly string[];
  body: BodyType | null;
  bodyDescription?: string;
  write: boolean;
  /** May discard existing data (deletes and full-replacement edits). */
  destructive: boolean;
  effect: Effect;
  download: boolean;
  notes: string;
  /** Status in reference docs; `not-documented` is not a negative live result. */
  verified: VerificationStatus;
}

export type EndpointInput = Omit<
  EndpointDefinition,
  | "category"
  | "effect"
  | "params"
  | "pathParams"
  | "body"
  | "write"
  | "destructive"
  | "download"
  | "notes"
  | "verified"
> &
  Partial<
    Pick<
      EndpointDefinition,
      | "params"
      | "pathParams"
      | "body"
      | "write"
      | "destructive"
      | "download"
      | "notes"
      | "verified"
    >
  >;

/** Required query parameter. */
export const r = (type: QueryType, description?: string): QueryParameterDefinition => ({
  type,
  required: true,
  ...(description === undefined ? {} : { description }),
});

/** Optional query parameter, omitted when its value is null. */
export const o = (type: QueryType, description?: string): QueryParameterDefinition => ({
  type,
  required: false,
  default: null,
  ...(description === undefined ? {} : { description }),
});

/** Query parameter always sent, with the Python method's default. */
export const d = (
  type: QueryType,
  value: QueryDefault,
  description?: string,
): QueryParameterDefinition => ({
  type,
  required: true,
  default: value,
  ...(description === undefined ? {} : { description }),
});

/** Operations that permanently delete user data (need the "full" permission level). */
export const DATA_DELETING_OPERATIONS: ReadonlySet<string> = new Set([
  // catalog.ts
  "delete_activity",
  "delete_weigh_in",
  "delete_weigh_ins",
  "delete_blood_pressure",
  "delete_jetlag_trip",
  "delete_gear",
  "delete_workout",
  "delete_training_plan",
  "delete_calendar_event",
  "delete_calendar_note",
  "delete_course",
  // catalog-extended.ts: activities, segments and social content
  "delete_activity_image",
  "delete_multi_day_activity",
  "delete_segment",
  "delete_comment",
  "delete_group",
  "delete_group_announcement",
  "delete_group_post",
  // health, sleep and women's health
  "delete_nap",
  "delete_health_snapshot",
  "delete_daily_event",
  "delete_abnormal_heart_rate_alert",
  "delete_menstrual_daily_log",
  "delete_pregnancy",
  "delete_glucose_reading",
  "delete_critical_swim_speed",
  // achievements and challenges
  "delete_personal_record",
  "delete_activity_goal",
  "delete_user_goal",
  "delete_adhoc_challenge",
  "delete_group_challenge",
  // nutrition
  "delete_food_logs",
  "delete_custom_food",
  "delete_custom_meal",
  "delete_recipe",
  "delete_nutrition_photo",
  // training, workouts and gear
  "delete_training_plan_workout",
  "delete_training_plan_note",
  "delete_strength_benchmark",
  "delete_gear_collection",
  // devices, profile and golf
  "remove_device",
  "delete_device_backups",
  "delete_privacy_zone",
  "revoke_personal_api_key",
  "delete_golf_scorecard",
  "delete_golf_club",
  "delete_golf_tournament",
]);

export const e = (category: Category, input: EndpointInput): EndpointDefinition => ({
  ...input,
  category,
  effect: !(input.write ?? false) ? "read" : DATA_DELETING_OPERATIONS.has(input.id) ? "delete" : "write",
  params: input.params ?? {},
  pathParams: input.pathParams ?? [],
  body: input.body ?? null,
  write: input.write ?? false,
  destructive: input.destructive ?? false,
  download: input.download ?? false,
  notes: input.notes ?? "",
  verified: input.verified ?? "not-documented",
});
