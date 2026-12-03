import { withFileLock } from '../platform/lock.js';
import type { AppPaths } from '../platform/paths.js';
import { GarminAuthError, refreshTokens } from './sso.js';
import type { GarminProfile, Region, StoredAccount, TokenSet } from './types.js';
import { domainFor, nativeHeaders, upstreamFetchUrl } from './upstream.js';
import type { AccountVault } from './vault.js';

export type QueryValue = string | number | boolean | null | undefined | readonly (string | number | boolean)[];
export type Query = Record<string, QueryValue>;

export type GarminRequest = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  path: string;
  query?: Query;
  body?: unknown;
  rawBody?: string;
  formData?: FormData;
  headers?: Record<string, string>;
  /** Maximum accepted response size in bytes (default 25 MiB). */
  maxBytes?: number;
};

export type GarminResponse = { status: number; contentType: string; buffer: Buffer; filename?: string };

export class GarminApiError extends Error {
  constructor(message: string, readonly status = 0, readonly code = 'api_error', readonly retryAfter?: string) {
    super(message);
    this.name = 'GarminApiError';
  }
}

export class GarminNotConnectedError extends Error {
  readonly code = 'not_connected';
  constructor() {
    super('Garmin is not connected yet. Open the Garmin Connect MCP app (or run `garmin-connect-mcp login`) to sign in.');
    this.name = 'GarminNotConnectedError';
  }
}

export function resolveGarminUrl(region: Region, path: string, query: Query = {}): URL {
  const domain = domainFor(region);
  let url: URL;
  if (path.startsWith('https://')) {
    url = new URL(path);
    if (![`connectapi.${domain}`, `ghs.${domain}`].includes(url.host)) throw new GarminApiError('Only Garmin Connect API and ECG hosts are allowed', 400, 'invalid_path');
    if (url.username || url.password || url.search || url.hash) throw new GarminApiError('Put query values in the query argument, not the path', 400, 'invalid_path');
  } else {
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('?') || path.includes('#') || path.includes('\\')) {
      throw new GarminApiError('Path must be a clean absolute API path', 400, 'invalid_path');
    }
    let decoded: string;
    try { decoded = decodeURIComponent(path); } catch { throw new GarminApiError('Invalid path encoding', 400, 'invalid_path'); }
    if (decoded.split('/').some((segment) => segment.split(';', 1)[0] === '..') || decoded.includes('\\')) {
      throw new GarminApiError('Path traversal is not allowed', 400, 'invalid_path');
    }
    url = new URL(`https://connectapi.${domain}${path}`);
  }
  for (const [key, raw] of Object.entries(query)) {
    if (raw === null || raw === undefined) continue;
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) url.searchParams.append(key, String(value));
  }
  return url;
}

async function readLimited(response: Response, maximum: number): Promise<Buffer> {
  const announced = Number(response.headers.get('content-length') ?? 0);
  if (announced > maximum) throw new GarminApiError(`Garmin's response is larger than the ${Math.round(maximum / 1048576)} MiB safety limit`, 502, 'response_too_large');
  if (!response.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel().catch(() => undefined);
        throw new GarminApiError(`Garmin's response is larger than the ${Math.round(maximum / 1048576)} MiB safety limit`, 502, 'response_too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function safeErrorDetail(buffer: Buffer): string {
  try {
    const value = JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
    const detail = value.message ?? value.errorMessage ?? value.content ?? value.error ?? value.detail;
    if (typeof detail === 'string') return detail.slice(0, 400);
    if (detail && typeof detail === 'object' && 'message' in detail && typeof (detail as { message: unknown }).message === 'string') return (detail as { message: string }).message.slice(0, 400);
  } catch { /* never reflect HTML pages or arbitrary bodies */ }
  return '';
}

function filenameFrom(disposition: string | null): string | undefined {
  if (!disposition) return undefined;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  const raw = star?.[1] ? decodeURIComponent(star[1]) : plain?.[1];
  const cleaned = raw?.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f"<>|:*?]/g, '').trim();
  return cleaned ? cleaned.slice(0, 160) : undefined;
}

const FRESH_MARGIN_MS = 5 * 60_000;
/** Keep-alive: refresh when the ~24 h access token has under 3 h left (so remote requests never wait on a refresh)… */
const KEEPALIVE_ACCESS_MARGIN_MS = 3 * 60 * 60_000;
/** …and long before the ~30-day, single-use refresh token could lapse. */
const KEEPALIVE_REFRESH_MARGIN_MS = 20 * 24 * 60 * 60_000;
const KEEPALIVE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const PROFILE_TTL_MS = 12 * 60 * 60_000;
const ALLOWED_HEADERS = new Set(['accept', 'content-type', 'range', 'nk', 'di-backend', 'connect-csrf-token', 'x-requested-with', 'sec-fetch-site', 'json-response-body', 'version', 'x-lang', 'image-size']);

type ClientDependencies = { refresh: typeof refreshTokens };

/** Authenticated access to Garmin Connect's private API for the single connected account. */
export class GarminClient {
  private profileMemo: (GarminProfile & { subject: string }) | null = null;

  constructor(
    private readonly paths: AppPaths,
    private readonly vault: AccountVault,
    private readonly deps: ClientDependencies = { refresh: refreshTokens },
  ) {}

  async account(): Promise<StoredAccount> {
    const account = await this.vault.load();
    if (!account) throw new GarminNotConnectedError();
    return account;
  }

  async region(): Promise<Region> {
    return (await this.account()).region;
  }

  /** Return an account whose access token is valid, refreshing under a cross-process lock. */
  private async validAccount(rejectedToken?: string): Promise<StoredAccount> {
    const fresh = (account: StoredAccount): boolean => account.tokens.expiresAt * 1000 > Date.now() + FRESH_MARGIN_MS;
    const current = await this.account();
    if (!rejectedToken && fresh(current)) return current;
    return withFileLock(this.paths.locksDir, 'garmin-token-refresh', async () => {
      const latest = await this.account();
      // Another process may have refreshed while we waited for the lock.
      if (rejectedToken ? latest.tokens.accessToken !== rejectedToken : fresh(latest)) return latest;
      let tokens: TokenSet;
      try {
        tokens = await this.deps.refresh(latest.tokens, latest.region);
      } catch (error) {
        if (error instanceof GarminAuthError && error.code === 'reauth_required') await this.vault.markNeedsReauth(error.message);
        throw error;
      }
      const updated: StoredAccount = { ...latest, tokens, savedAt: new Date().toISOString() };
      await this.vault.save(updated);
      await this.vault.clearAuthState();
      return updated;
    });
  }

  /**
   * Keep the sign-in alive without anyone using Garmin. Garmin's refresh token is single-use and lapses
   * about 30 days after it was issued, so the background agent calls this hourly: it refreshes once a day
   * (keeping the access token valid for remote use) and long before the refresh token could lapse.
   * Transient failures (offline, Garmin down) never sign anyone out; only Garmin rejecting the token does.
   */
  async keepAlive(now = Date.now()): Promise<'not-signed-in' | 'fresh' | 'refreshed'> {
    const account = await this.vault.load();
    if (!account) return 'not-signed-in';
    const accessLeft = account.tokens.expiresAt * 1000 - now;
    const refreshLeft = account.tokens.refreshExpiresAt ? account.tokens.refreshExpiresAt * 1000 - now : null;
    const sinceRefresh = now - (Date.parse(account.savedAt) || 0);
    const due = accessLeft < KEEPALIVE_ACCESS_MARGIN_MS
      || (refreshLeft !== null ? refreshLeft < KEEPALIVE_REFRESH_MARGIN_MS : sinceRefresh > KEEPALIVE_MAX_AGE_MS);
    if (!due) return 'fresh';
    // Treating the current token as rejected forces one refresh, unless another process refreshes first.
    await this.validAccount(account.tokens.accessToken);
    return 'refreshed';
  }

  async request(input: GarminRequest): Promise<GarminResponse> {
    let account = await this.validAccount();
    let response = await this.send(account, input);
    if (response.status === 401) {
      // A 401 means Garmin did not process the request, so one retry after refreshing is safe.
      // (If Garmin rejects the refresh itself, validAccount marks the account as needing sign-in.)
      account = await this.validAccount(account.tokens.accessToken);
      response = await this.send(account, input);
      if (response.status === 401) {
        // The token was just renewed, so this is not a sign-in problem: don't tell the user they're signed out.
        throw new GarminApiError(`Garmin refused this request even with a freshly renewed sign-in${(d => d ? `: ${d}` : '')(safeErrorDetail(response.buffer))}. This feature may not be available for this account or device.`, 401, 'forbidden');
      }
    }
    if (response.status < 400) await this.clearStaleReauth();
    return this.validate(response);
  }

  /** A request just worked, so an old "sign in again" flag (say, from a past outage) is wrong: clear it. */
  private async clearStaleReauth(): Promise<void> {
    if ((await this.vault.authState()).needsReauth) await this.vault.clearAuthState();
  }

  async getJson<T = unknown>(path: string, query?: Query): Promise<T> {
    const response = await this.request({ path, ...(query ? { query } : {}) });
    if (!response.buffer.length) return null as T;
    return JSON.parse(response.buffer.toString('utf8')) as T;
  }

  /** Cached profile (display name, full name, timezone); refreshed every 12 hours. */
  async profile(force = false): Promise<GarminProfile & { subject: string }> {
    const account = await this.account();
    if (!force && this.profileMemo?.subject === account.subject) return this.profileMemo;
    const cached = await this.vault.cachedProfile();
    if (!force && cached?.subject === account.subject && Date.now() - Date.parse(cached.fetchedAt) < PROFILE_TTL_MS && cached.displayName) {
      this.profileMemo = cached as GarminProfile & { subject: string };
      return this.profileMemo;
    }
    const social = await this.getJson<Record<string, unknown>>('/userprofile-service/socialProfile');
    const displayName = typeof social?.displayName === 'string' ? social.displayName : undefined;
    let timeZone: string | undefined;
    let measurementSystem: string | undefined;
    if (displayName) {
      try {
        const info = await this.getJson<Record<string, unknown>>(`/userprofile-service/userprofile/personal-information/${encodeURIComponent(displayName)}`);
        const userInfo = info?.userInfo && typeof info.userInfo === 'object' ? info.userInfo as Record<string, unknown> : {};
        const candidate = info?.timeZone ?? userInfo.timeZone;
        if (typeof candidate === 'string' && candidate) timeZone = candidate;
      } catch { /* optional */ }
    }
    try {
      const settings = await this.getJson<Record<string, unknown>>('/userprofile-service/userprofile/user-settings');
      const userData = settings?.userData && typeof settings.userData === 'object' ? settings.userData as Record<string, unknown> : {};
      if (typeof userData.measurementSystem === 'string') measurementSystem = userData.measurementSystem;
      if (!timeZone && typeof userData.timeZone === 'string') timeZone = userData.timeZone;
    } catch { /* optional */ }
    const profile: GarminProfile & { subject: string } = {
      subject: account.subject,
      ...(social?.profileId !== undefined ? { profileId: social.profileId as number | string } : {}),
      ...(displayName ? { displayName } : {}),
      ...(typeof social?.fullName === 'string' ? { fullName: social.fullName } : {}),
      ...(typeof social?.userName === 'string' ? { userName: social.userName } : {}),
      ...(typeof social?.location === 'string' ? { location: social.location } : {}),
      ...(typeof social?.profileImageUrlMedium === 'string' ? { profileImageUrl: social.profileImageUrlMedium } : {}),
      ...(timeZone ? { timeZone } : {}),
      ...(measurementSystem ? { measurementSystem } : {}),
      fetchedAt: new Date().toISOString(),
    };
    await this.vault.saveProfile(profile);
    this.profileMemo = profile;
    return profile;
  }

  async displayName(): Promise<string> {
    const name = (await this.profile()).displayName;
    if (!name) throw new GarminApiError('Garmin did not return a display name for this account', 502, 'profile_unavailable');
    return name;
  }

  async timeZone(): Promise<string> {
    try {
      const zone = (await this.profile()).timeZone;
      if (zone && Intl.DateTimeFormat(undefined, { timeZone: zone })) return zone;
    } catch { /* fall back to this computer's timezone */ }
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }

  /** Today's date (YYYY-MM-DD) in the user's Garmin timezone. */
  async today(): Promise<string> {
    return dateInZone(new Date(), await this.timeZone());
  }

  private async send(account: StoredAccount, input: GarminRequest, redirectsLeft = 3, target?: URL): Promise<GarminResponse> {
    const method = input.method ?? 'GET';
    const url = target ?? resolveGarminUrl(account.region, input.path, input.query);
    const garminHost = url.host.endsWith(`.${domainFor(account.region)}`);
    const headers: Record<string, string> = garminHost ? nativeHeaders(account.tokens.accessToken) : { Accept: '*/*' };
    for (const [name, value] of Object.entries(input.headers ?? {})) {
      if (ALLOWED_HEADERS.has(name.toLowerCase())) headers[name] = value;
    }
    if (input.body !== undefined && !Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    const body = target ? undefined : input.formData ?? input.rawBody ?? (input.body === undefined ? undefined : JSON.stringify(input.body));
    let response: Response;
    try {
      response = await fetch(upstreamFetchUrl(url), { method: target ? 'GET' : method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new GarminApiError('Could not reach Garmin Connect. Check your internet connection.', 502, 'upstream_unavailable');
    }
    if ([301, 302, 303, 307, 308].includes(response.status) && redirectsLeft > 0) {
      const location = response.headers.get('location');
      await response.arrayBuffer().catch(() => undefined);
      if (location) {
        const next = new URL(location, url);
        if (next.protocol !== 'https:') throw new GarminApiError('Garmin redirected to an insecure URL', 502, 'invalid_redirect');
        // Only GET-style downloads follow redirects, and tokens are only sent to Garmin hosts.
        if (method === 'GET' || response.status === 303) return this.send(account, { ...input, method: 'GET' }, redirectsLeft - 1, next);
      }
    }
    const buffer = await readLimited(response, input.maxBytes ?? 25 * 1024 * 1024);
    const filename = filenameFrom(response.headers.get('content-disposition'));
    return { status: response.status, contentType: response.headers.get('content-type') ?? 'application/octet-stream', buffer, ...(filename ? { filename } : {}) };
  }

  private validate(response: GarminResponse): GarminResponse {
    if (response.status < 400) return response;
    const detail = safeErrorDetail(response.buffer);
    switch (response.status) {
      case 401: throw new GarminApiError('Garmin rejected the saved sign-in. Open Garmin Connect MCP and sign in again.', 401, 'reauth_required');
      case 403: throw new GarminApiError(`Garmin denied this request${detail ? `: ${detail}` : ' (the feature may need a compatible device, a Garmin Connect+ subscription, or may be unavailable in your region)'}`, 403, 'forbidden');
      case 404: throw new GarminApiError(`Garmin could not find this item${detail ? `: ${detail}` : ', or your account/device does not have this feature'}`, 404, 'not_found');
      case 409: throw new GarminApiError(`Garmin reported a conflict${detail ? `: ${detail}` : ''}`, 409, 'conflict');
      case 412: throw new GarminApiError('Garmin needs your consent before data can be changed or uploaded (this affects some EU accounts). Open Garmin Connect, accept the data upload/processing consent in Settings → Data, then try again.', 412, 'consent_required');
      case 429: throw new GarminApiError('Garmin is rate-limiting requests. Wait a minute and try again.', 429, 'rate_limited');
      default: throw new GarminApiError(`Garmin returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`, response.status);
    }
  }
}

export function dateInZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
