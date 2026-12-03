import type { Region } from './types.js';

export function domainFor(region: Region): 'garmin.com' | 'garmin.cn' {
  return region === 'china' ? 'garmin.cn' : 'garmin.com';
}

/**
 * Test-only redirection of every Garmin host to a local fake server. Requires both
 * variables so a stray setting can never send real tokens elsewhere in normal use.
 */
export function upstreamFetchUrl(url: URL | string, env: NodeJS.ProcessEnv = process.env): URL {
  const target = new URL(url);
  const origin = env.GARMIN_MCP_TEST_ORIGIN;
  if (env.GARMIN_MCP_TEST_MODE !== '1' || !origin) return target;
  const fake = new URL(origin);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(fake.hostname)) throw new Error('GARMIN_MCP_TEST_ORIGIN must be a loopback URL');
  return new URL(`/__garmin/${target.host}${target.pathname}${target.search}`, fake);
}

export function testMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GARMIN_MCP_TEST_MODE === '1';
}

export const NATIVE_USER_AGENT = 'GCM-Android-5.23';
export const NATIVE_X_USER_AGENT = 'com.garmin.android.apps.connectmobile/5.23; ; Google/sdk_gphone64_arm64/google; Android/33; Dalvik/2.1.0';

export function nativeHeaders(accessToken?: string): Record<string, string> {
  return {
    'User-Agent': NATIVE_USER_AGENT,
    'X-Garmin-User-Agent': NATIVE_X_USER_AGENT,
    'X-Garmin-Paired-App-Version': '10861',
    'X-Garmin-Client-Platform': 'Android',
    'X-App-Ver': '10861',
    'X-Lang': 'en',
    'X-GCExperience': 'GC5',
    'Accept-Language': 'en-US,en;q=0.9',
    Accept: 'application/json',
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };
}
