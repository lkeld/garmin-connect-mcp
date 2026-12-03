/**
 * Garmin SSO and DI OAuth2, implemented directly (no Python, no Garmin client library).
 *
 * Two sign-in paths produce the same Garmin service ticket:
 * 1. Native desktop apps host Garmin's own mobile sign-in page in a web view. The page
 *    runs in "thick client" mode for GCM_IOS_DARK and posts USER_AUTHENTICATED with the
 *    service ticket to `GMNEventHandler` (see `browserSignIn`). CAPTCHA, every MFA method
 *    and password reset are handled by Garmin's page; this code never sees the password.
 * 2. The CLI and remote server submit email/password to the same SSO JSON API and handle
 *    MFA (`credentialLogin` / `completeMfa`).
 * The ticket is exchanged at diauth for DI OAuth2 access/refresh tokens.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { domainFor, nativeHeaders, testMode, upstreamFetchUrl } from './upstream.js';
import type { LoginMfa, LoginSuccess, MfaState, Region, TokenSet } from './types.js';

export const DI_GRANT_TYPE = 'https://connectapi.garmin.com/di-oauth2-service/oauth/grant/service_ticket';
export const DI_CLIENT_IDS = [
  'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2',
  'GARMIN_CONNECT_MOBILE_ANDROID_DI_2024Q4',
  'GARMIN_CONNECT_MOBILE_ANDROID_DI',
  'GARMIN_CONNECT_MOBILE_IOS_DI',
] as const;
export const IOS_SSO_CLIENT = 'GCM_IOS_DARK';
export const PORTAL_SSO_CLIENT = 'GarminConnect';
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class GarminAuthError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false) {
    super(message);
    this.name = 'GarminAuthError';
  }
}

export function serviceUrlFor(region: Region): string {
  return `https://mobile.integration.${domainFor(region)}/gcm/ios`;
}

/** Everything a native web view needs to host Garmin's sign-in page. */
export function browserSignIn(region: Region, env: NodeJS.ProcessEnv = process.env) {
  const domain = domainFor(region);
  const serviceUrl = serviceUrlFor(region);
  const realUrl = `https://sso.${domain}/mobile/sso/en_US/sign-in?${new URLSearchParams({ clientId: IOS_SSO_CLIENT, service: serviceUrl })}`;
  // In test mode the desktop apps load the local fake Garmin page (scripts/fake-garmin.mjs).
  const signInUrl = testMode(env) && env.GARMIN_MCP_TEST_ORIGIN ? upstreamFetchUrl(realUrl, env).href : realUrl;
  const testHost = signInUrl === realUrl ? [] : [new URL(signInUrl).host];
  return {
    region,
    signInUrl,
    serviceUrl,
    clientId: IOS_SSO_CLIENT,
    /** WKWebView and WebKitGTK: register a script message handler with this name. */
    messageHandlerName: 'GMNEventHandler',
    /** WebView2 (Windows) lacks webkit.messageHandlers; inject this before navigation. */
    webView2BridgeScript: "(function(){if(window.GMNEventHandler)return;window.GMNEventHandler={handleEvent:function(m){try{window.chrome.webview.postMessage(typeof m==='string'?m:JSON.stringify(m));}catch(e){}}};})();",
    /** Event types the page sends; USER_AUTHENTICATED carries data.serviceTicket. */
    events: ['PAGE_LOAD', 'COMMUNICATION', 'USER_AUTHENTICATED', 'USER_EXIT', 'SESSION_EXPIRED'],
    /** Fallback: if the page navigates to serviceUrl?ticket=..., take the ticket from the URL. */
    ticketQueryParameter: 'ticket',
    allowedHosts: [`sso.${domain}`, `static.${domain}`, `www.${domain}`, 'www.google.com', 'www.gstatic.com', 'www.recaptcha.net', 'appleid.apple.com', 'accounts.google.com', ...testHost],
  };
}

export function jwtClaims(token: string): Record<string, unknown> {
  try {
    const [header, payload] = token.split('.');
    if (!header || !payload) return {};
    const parsedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (parsedHeader.alg === 'none') return {};
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

class CookieJar {
  private readonly values = new Map<string, string>();
  constructor(cookies: { name: string; value: string }[] = []) {
    for (const cookie of cookies) this.values.set(cookie.name, cookie.value);
  }
  capture(response: Response): void {
    const headers = response.headers as Headers & { getSetCookie?: () => string[] };
    for (const header of headers.getSetCookie?.() ?? []) {
      const [pair] = header.split(';');
      const index = pair?.indexOf('=') ?? -1;
      if (!pair || index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (!value || /max-age=0|expires=thu, 01 jan 1970/i.test(header)) this.values.delete(name);
      else this.values.set(name, value);
    }
  }
  header(): string {
    return [...this.values].map(([name, value]) => `${name}=${value}`).join('; ');
  }
  toJSON(): { name: string; value: string }[] {
    return [...this.values].map(([name, value]) => ({ name, value }));
  }
}

async function garminFetch(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 30_000, ...rest } = init;
  try {
    return await fetch(upstreamFetchUrl(url), { redirect: 'manual', ...rest, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new GarminAuthError('network', 'Could not reach Garmin. Check your internet connection and try again.', true);
  }
}

function checkBlocked(response: Response, context: string): void {
  if (response.status === 427 || response.status === 429) throw new GarminAuthError('rate_limited', `Garmin is rate-limiting ${context}. Wait a few minutes before trying again.`, true);
  if (response.status === 403) throw new GarminAuthError('upstream_blocked', `Garmin blocked ${context}. Try again later, or sign in from the Garmin Connect MCP app.`, true);
}

export function tokenSetFrom(data: Record<string, unknown>, fallbackClientId: string, previousRefresh?: string): TokenSet {
  const access = data.access_token;
  const refresh = typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : previousRefresh;
  if (typeof access !== 'string' || !access || typeof refresh !== 'string' || !refresh) {
    throw new GarminAuthError('upstream', 'Garmin returned an incomplete token response', true);
  }
  const claims = jwtClaims(access);
  const now = Math.floor(Date.now() / 1000);
  const expiresIn = Number(data.expires_in ?? 3600);
  const expiresAt = typeof claims.exp === 'number' ? Math.floor(claims.exp) : now + (Number.isFinite(expiresIn) ? Math.floor(expiresIn) : 3600);
  if (expiresAt <= now) throw new GarminAuthError('upstream', 'Garmin returned an already-expired token', true);
  const refreshIn = Number(data.refresh_token_expires_in);
  return {
    accessToken: access,
    refreshToken: refresh,
    clientId: typeof claims.client_id === 'string' && claims.client_id ? claims.client_id : fallbackClientId,
    expiresAt,
    ...(Number.isFinite(refreshIn) && refreshIn > 0 ? { refreshExpiresAt: now + Math.floor(refreshIn) } : {}),
  };
}

async function diTokenRequest(region: Region, clientId: string, form: Record<string, string>): Promise<Response> {
  const headers: Record<string, string> = {
    ...nativeHeaders(),
    Authorization: `Basic ${Buffer.from(`${clientId}:`).toString('base64')}`,
    Accept: 'application/json,text/html;q=0.9,*/*;q=0.8',
    'Content-Type': 'application/x-www-form-urlencoded',
    'Cache-Control': 'no-cache',
  };
  const response = await garminFetch(`https://diauth.${domainFor(region)}/di-oauth2-service/oauth/token`, {
    method: 'POST', headers, body: new URLSearchParams(form).toString(),
  });
  checkBlocked(response, 'the token exchange');
  return response;
}

/** Exchange an SSO service ticket for DI OAuth2 tokens, trying each known DI client ID. */
export async function exchangeServiceTicket(ticket: string, region: Region, serviceUrl = serviceUrlFor(region)): Promise<TokenSet> {
  if (!/^ST-[A-Za-z0-9._-]{4,512}$/.test(ticket)) throw new GarminAuthError('invalid_ticket', 'The Garmin sign-in ticket is not in the expected format');
  let lastStatus = 0;
  let ticketRejected = false;
  for (const clientId of DI_CLIENT_IDS) {
    const response = await diTokenRequest(region, clientId, {
      client_id: clientId,
      service_ticket: ticket,
      grant_type: DI_GRANT_TYPE,
      service_url: serviceUrl,
    });
    lastStatus = response.status;
    const text = await response.text();
    if (!response.ok) {
      if (/invalid service ticket|ticket.*(expired|used)/i.test(text)) ticketRejected = true;
      continue;
    }
    try {
      return tokenSetFrom(JSON.parse(text) as Record<string, unknown>, clientId);
    } catch { /* try the next DI client */ }
  }
  if (ticketRejected) throw new GarminAuthError('invalid_ticket', 'The Garmin sign-in ticket expired or was already used. Please sign in again.');
  throw new GarminAuthError('upstream', `Garmin could not complete sign-in (token exchange returned HTTP ${lastStatus}). Please try again.`, true);
}

/** Load the authenticated user's social profile; returns a stable account subject. */
export async function verifyProfile(tokens: TokenSet, region: Region): Promise<{ subject: string; profile: Record<string, unknown> }> {
  const response = await garminFetch(`https://connectapi.${domainFor(region)}/userprofile-service/socialProfile`, { headers: nativeHeaders(tokens.accessToken) });
  if (response.status === 401) throw new GarminAuthError('reauth_required', 'Garmin rejected the new session. Please sign in again.');
  checkBlocked(response, 'profile verification');
  if (!response.ok) throw new GarminAuthError('upstream', `Garmin profile verification returned HTTP ${response.status}`, true);
  let profile: Record<string, unknown>;
  try {
    profile = await response.json() as Record<string, unknown>;
  } catch {
    throw new GarminAuthError('upstream', 'Garmin returned an invalid profile response', true);
  }
  const profileId = profile.profileId;
  if ((typeof profileId === 'string' || typeof profileId === 'number') && String(profileId)) return { subject: `profile:${profileId}`, profile };
  const claims = jwtClaims(tokens.accessToken);
  for (const key of ['garmin_guid', 'sub']) {
    const value = claims[key];
    if ((typeof value === 'string' || typeof value === 'number') && String(value)) return { subject: `jwt:${key}:${value}`, profile };
  }
  throw new GarminAuthError('upstream', 'The Garmin account had no stable identifier');
}

export async function completeTicketLogin(ticket: string, region: Region, serviceUrl?: string): Promise<LoginSuccess> {
  const tokens = await exchangeServiceTicket(ticket, region, serviceUrl);
  const { subject, profile } = await verifyProfile(tokens, region);
  return { status: 'success', subject, tokens, profile };
}

type FlowConfig = { root: string; signIn: string; clientId: string; serviceUrl: string; userAgent: string; delay: [number, number] };

function flowConfig(flow: 'ios' | 'portal', domain: string): FlowConfig {
  return flow === 'ios'
    ? { root: `https://sso.${domain}/mobile`, signIn: `https://sso.${domain}/mobile/sso/en_US/sign-in`, clientId: IOS_SSO_CLIENT, serviceUrl: `https://mobile.integration.${domain}/gcm/ios`, userAgent: IOS_UA, delay: [1.5, 3.5] }
    : { root: `https://sso.${domain}/portal`, signIn: `https://sso.${domain}/portal/sso/en-US/sign-in`, clientId: PORTAL_SSO_CLIENT, serviceUrl: `https://connect.${domain}/app`, userAgent: DESKTOP_UA, delay: [4, 8] };
}

function regionForDomain(domain: string): Region {
  return domain === 'garmin.cn' ? 'china' : 'global';
}

async function readSsoJson(response: Response, context: string): Promise<Record<string, unknown>> {
  checkBlocked(response, context);
  const text = await response.text();
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* handled below */ }
  throw new GarminAuthError('upstream', `Garmin ${context} returned HTTP ${response.status} instead of JSON; the sign-in service may have changed`, true);
}

function responseType(payload: Record<string, unknown>): string {
  const status = payload.responseStatus;
  return status && typeof status === 'object' && 'type' in status ? String((status as { type: unknown }).type) : '';
}

function failureForType(type: string): GarminAuthError {
  switch (type) {
    case 'INVALID_USERNAME_PASSWORD': return new GarminAuthError('invalid_credentials', 'Garmin did not accept that email and password. Passwords are case-sensitive.');
    case 'CAPTCHA_REQUIRED': return new GarminAuthError('captcha_required', 'Garmin wants to confirm you are human. Sign in with the Garmin Connect MCP desktop app (it shows Garmin\'s own sign-in page), or try again later.', true);
    case 'ACCOUNT_LOCKED': return new GarminAuthError('account_locked', 'Garmin has temporarily locked this account after too many attempts. Reset your password at garmin.com or wait before retrying.');
    case 'LOGIN_DENIED': return new GarminAuthError('login_denied', 'Garmin denied this sign-in. Sign in at connect.garmin.com in a browser to check your account.');
    case 'ACCOUNT_DEMOTED': case 'PASSWORD_EXPIRED': case 'RESET_PASSWORD': case 'PERMANENT_MFA_SETUP_REQUIRED': case 'PERMANENT_MFA_SETUP_REQUIRED_RESET_PASSWORD':
      return new GarminAuthError('account_action_required', 'Garmin needs you to finish a step on your account first (for example a password reset or two-step verification setup). Sign in at connect.garmin.com, then try again.');
    default: return new GarminAuthError('upstream', 'Garmin sign-in did not complete; the sign-in service may have changed. Try the desktop app sign-in.', true);
  }
}

async function credentialFlow(flow: 'ios' | 'portal', region: Region, username: string, password: string): Promise<LoginSuccess | LoginMfa> {
  const domain = domainFor(region);
  const config = flowConfig(flow, domain);
  const jar = new CookieJar();
  const page = await garminFetch(`${config.signIn}?${new URLSearchParams({ clientId: config.clientId, service: config.serviceUrl })}`, {
    headers: { 'User-Agent': config.userAgent, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' },
  });
  checkBlocked(page, 'the sign-in page');
  jar.capture(page);
  await page.arrayBuffer().catch(() => undefined);
  if (!testMode()) await sleep(Math.round((config.delay[0] + Math.random() * (config.delay[1] - config.delay[0])) * 1000));

  const loginParams = { clientId: config.clientId, locale: 'en-US', service: config.serviceUrl };
  const postHeaders = {
    'User-Agent': config.userAgent,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Content-Type': 'application/json',
    Origin: `https://sso.${domain}`,
    Referer: `${config.signIn}?clientId=${config.clientId}&service=${config.serviceUrl}`,
  };
  const response = await garminFetch(`${config.root}/api/login?${new URLSearchParams(loginParams)}`, {
    method: 'POST',
    headers: { ...postHeaders, Cookie: jar.header() },
    body: JSON.stringify({ username, password, rememberMe: true, captchaToken: '' }),
  });
  jar.capture(response);
  const payload = await readSsoJson(response, 'sign-in');
  const type = responseType(payload);
  if (type === 'MFA_REQUIRED') {
    const info = payload.customerMfaInfo && typeof payload.customerMfaInfo === 'object' ? payload.customerMfaInfo as Record<string, unknown> : {};
    const method = String(info.mfaLastMethodUsed ?? 'email');
    const state: MfaState = { domain, flow, method, loginParams, postHeaders, serviceUrl: config.serviceUrl, cookies: jar.toJSON() };
    return { status: 'mfa', method, state };
  }
  if (type === 'SUCCESSFUL' && typeof payload.serviceTicketId === 'string') {
    return completeTicketLogin(payload.serviceTicketId, region, config.serviceUrl);
  }
  const error = payload.error;
  if (error && typeof error === 'object' && String((error as Record<string, unknown>)['status-code']) === '429') {
    throw new GarminAuthError('rate_limited', 'Garmin is rate-limiting sign-in. Wait a few minutes before trying again.', true);
  }
  throw failureForType(type);
}

/** Email/password sign-in using Garmin's mobile SSO API, falling back to the portal flow. */
export async function credentialLogin(username: string, password: string, region: Region): Promise<LoginSuccess | LoginMfa> {
  if (!username.trim() || !password) throw new GarminAuthError('invalid_request', 'Email and password are required');
  let lastFailure: GarminAuthError | undefined;
  for (const flow of ['ios', 'portal'] as const) {
    try {
      return await credentialFlow(flow, region, username.trim(), password);
    } catch (error) {
      if (!(error instanceof GarminAuthError)) throw error;
      if (!error.retryable || error.code === 'captcha_required') throw error;
      lastFailure = error;
    }
  }
  throw lastFailure ?? new GarminAuthError('upstream', 'Garmin sign-in failed', true);
}

/** Submit the verification code for a pending MFA sign-in. */
export async function completeMfa(code: string, state: MfaState): Promise<LoginSuccess> {
  const trimmed = code.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9-]{4,32}$/.test(trimmed)) throw new GarminAuthError('invalid_mfa', 'Enter the verification code Garmin sent you');
  if (state.domain !== 'garmin.com' && state.domain !== 'garmin.cn') throw new GarminAuthError('invalid_state', 'The saved verification session is invalid. Start again.');
  const region = regionForDomain(state.domain);
  const jar = new CookieJar(state.cookies);
  const body = JSON.stringify({ mfaMethod: state.method || 'email', mfaVerificationCode: trimmed, rememberMyBrowser: true, reconsentList: [], mfaSetup: false });
  const flows: ('ios' | 'portal')[] = state.flow === 'ios' ? ['ios', 'portal'] : ['portal', 'ios'];
  let lastMessage = 'Garmin did not accept that verification code. Check it and try again.';
  for (const flow of flows) {
    const config = flowConfig(flow, state.domain);
    const params = flow === state.flow ? state.loginParams : { clientId: config.clientId, locale: 'en-US', service: config.serviceUrl };
    const response = await garminFetch(`${config.root}/api/mfa/verifyCode?${new URLSearchParams(params)}`, {
      method: 'POST',
      headers: { ...state.postHeaders, Cookie: jar.header() },
      body,
    });
    jar.capture(response);
    const payload = await readSsoJson(response, 'verification');
    if (responseType(payload) === 'SUCCESSFUL' && typeof payload.serviceTicketId === 'string') {
      return completeTicketLogin(payload.serviceTicketId, region, flow === state.flow ? state.serviceUrl : config.serviceUrl);
    }
    if (responseType(payload) !== 'INVALID_USERNAME_PASSWORD') lastMessage = 'Garmin could not verify the code. If it expired, start the sign-in again to get a new one.';
  }
  throw new GarminAuthError('invalid_mfa', lastMessage, true);
}

/** Refresh DI OAuth2 tokens. `reauth_required` means the user must sign in again. */
export async function refreshTokens(tokens: TokenSet, region: Region): Promise<TokenSet> {
  const response = await diTokenRequest(region, tokens.clientId, {
    grant_type: 'refresh_token',
    client_id: tokens.clientId,
    refresh_token: tokens.refreshToken,
  });
  const text = await response.text();
  if (response.status === 400 || response.status === 401) throw new GarminAuthError('reauth_required', 'Your Garmin sign-in has expired. Open Garmin Connect MCP and sign in again.');
  if (!response.ok) throw new GarminAuthError('upstream', `Garmin token refresh returned HTTP ${response.status}`, true);
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new GarminAuthError('upstream', 'Garmin returned an invalid refresh response', true);
  }
  return tokenSetFrom(data, tokens.clientId, tokens.refreshToken);
}
