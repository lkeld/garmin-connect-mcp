import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserSignIn, completeMfa, credentialLogin, DI_CLIENT_IDS, exchangeServiceTicket, GarminAuthError, refreshTokens, tokenSetFrom } from '../src/garmin/sso.js';
import { fakeGarmin, useFakeOrigin, type FakeGarmin } from './helpers/runtime.js';
// @ts-expect-error -- plain ESM helper
import { fakeJwt } from '../scripts/fake-garmin.mjs';

let fake: FakeGarmin;

beforeAll(async () => {
  fake = fakeGarmin({ rejectTicketForClients: [DI_CLIENT_IDS[0]] });
  useFakeOrigin(await fake.listen());
});
afterAll(async () => { await fake.close(); });

describe('Garmin SSO (TypeScript port of the reference flow)', () => {
  it('signs in with email and password, falling back across DI client IDs', async () => {
    const result = await credentialLogin('runner@example.com', 'secret', 'global');
    expect(result.status).toBe('success');
    if (result.status !== 'success') return;
    expect(result.subject).toBe('profile:42');
    expect(result.tokens.clientId).toBe(DI_CLIENT_IDS[1]);
    const login = fake.state.requests.find((request) => request.path === '/mobile/api/login');
    expect(login?.query).toMatchObject({ clientId: 'GCM_IOS_DARK', locale: 'en-US' });
    expect(JSON.parse(login?.body ?? '{}')).toMatchObject({ username: 'runner@example.com', rememberMe: true, captchaToken: '' });
    const exchanges = fake.state.requests.filter((request) => request.host === 'diauth.garmin.com');
    expect(new URLSearchParams(exchanges.at(-1)?.body).get('service_url')).toBe('https://mobile.integration.garmin.com/gcm/ios');
  });

  it('maps Garmin rejection types to clear errors', async () => {
    await expect(credentialLogin('bad@example.com', 'x', 'global')).rejects.toMatchObject({ code: 'invalid_credentials' });
    await expect(credentialLogin('captcha@example.com', 'x', 'global')).rejects.toMatchObject({ code: 'captcha_required' });
    await expect(credentialLogin('blocked@example.com', 'x', 'global')).rejects.toMatchObject({ code: 'upstream_blocked' });
  });

  it('handles two-step verification with session cookies carried in the MFA state', async () => {
    const result = await credentialLogin('mfa@example.com', 'secret', 'global');
    expect(result.status).toBe('mfa');
    if (result.status !== 'mfa') return;
    expect(result.method).toBe('email');
    expect(result.state.cookies.map((cookie) => cookie.name)).toEqual(expect.arrayContaining(['GARMIN-SSO', 'MFA-PENDING']));
    await expect(completeMfa('000000', result.state)).rejects.toMatchObject({ code: 'invalid_mfa' });
    const success = await completeMfa('123 456', result.state);
    expect(success.subject).toBe('profile:42');
  });

  it('rejects malformed tickets locally and reports expired tickets clearly', async () => {
    await expect(exchangeServiceTicket('not-a-ticket', 'global')).rejects.toMatchObject({ code: 'invalid_ticket' });
    await expect(exchangeServiceTicket('ST-9999999-unknown-cas', 'global')).rejects.toMatchObject({ code: 'invalid_ticket' });
  });

  it('refreshes tokens and requires re-authentication when Garmin rejects the refresh token', async () => {
    const tokens = await exchangeServiceTicket('ST-0303030-fakeTicket-cas', 'global');
    const refreshed = await refreshTokens(tokens, 'global');
    expect(refreshed.accessToken).not.toBe(tokens.accessToken);
    fake.state.revokedRefresh.add(refreshed.refreshToken);
    await expect(refreshTokens(refreshed, 'global')).rejects.toBeInstanceOf(GarminAuthError);
    await expect(refreshTokens(refreshed, 'global')).rejects.toMatchObject({ code: 'reauth_required' });
  });

  it('derives expiry from the JWT and keeps the previous refresh token when none is returned', () => {
    const exp = Math.floor(Date.now() / 1000) + 1800;
    const tokens = tokenSetFrom({ access_token: fakeJwt({ exp, client_id: 'X' }) }, 'fallback', 'old-refresh');
    expect(tokens).toMatchObject({ expiresAt: exp, clientId: 'X', refreshToken: 'old-refresh' });
    expect(() => tokenSetFrom({ access_token: fakeJwt({ exp: 10 }), refresh_token: 'r' }, 'c')).toThrow(/expired/);
  });

  it('describes the native sign-in window and points it at the fake page in test mode', () => {
    const real = browserSignIn('china', {});
    expect(real.signInUrl).toBe('https://sso.garmin.cn/mobile/sso/en_US/sign-in?clientId=GCM_IOS_DARK&service=https%3A%2F%2Fmobile.integration.garmin.cn%2Fgcm%2Fios');
    expect(real.messageHandlerName).toBe('GMNEventHandler');
    const test = browserSignIn('global');
    expect(test.signInUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/__garmin\/sso\.garmin\.com\/mobile\/sso\/en_US\/sign-in\?/);
    expect(test.allowedHosts.some((host) => host.startsWith('127.0.0.1:'))).toBe(true);
  });
});
