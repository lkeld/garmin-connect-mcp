import { readFile, writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GarminClient } from '../src/garmin/client.js';
import { AccountVault } from '../src/garmin/vault.js';
import { SettingsStore } from '../src/settings.js';
import { fakeGarmin, testRuntime, useFakeOrigin, type FakeGarmin } from './helpers/runtime.js';

let fake: FakeGarmin;

beforeAll(async () => {
  fake = fakeGarmin();
  useFakeOrigin(await fake.listen());
});
afterAll(async () => { await fake.close(); });

describe('account sign-in, encrypted storage and token lifecycle', () => {
  it('signs in with a ticket from the native window and stores tokens encrypted', async () => {
    const { runtime } = await testRuntime();
    const account = await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
    expect(account).toMatchObject({ fullName: 'Test Runner', displayName: 'runner42', region: 'global' });
    const status = await runtime.account.status();
    expect(status).toMatchObject({ connected: true, needsReauth: false, secretStore: 'file', account: { fullName: 'Test Runner' } });
    const sealed = await readFile(runtime.paths.accountFile, 'utf8');
    const stored = await runtime.vault.load();
    expect(sealed).not.toContain(stored?.tokens.accessToken.slice(-20));
    expect(sealed).not.toContain(stored?.tokens.refreshToken);
    expect((await runtime.client.profile()).timeZone).toBe('Australia/Brisbane');
  });

  it('completes password + MFA sign-in using the sealed pending challenge', async () => {
    const { runtime } = await testRuntime();
    const first = await runtime.account.loginWithPassword('mfa@example.com', 'secret', 'global');
    expect(first.status).toBe('mfa');
    if (first.status !== 'mfa') return;
    const pending = await readFile(runtime.paths.pendingLoginFile, 'utf8');
    expect(pending).not.toContain('MFA-PENDING');
    await expect(runtime.account.submitMfa('A'.repeat(43), '123456')).rejects.toMatchObject({ code: 'invalid_state' });
    await expect(runtime.account.submitMfa(first.challenge, '999999')).rejects.toMatchObject({ code: 'invalid_mfa' });
    const account = await runtime.account.submitMfa(first.challenge, '123456');
    expect(account.displayName).toBe('runner42');
  });

  it('signs out completely', async () => {
    const { runtime } = await testRuntime();
    await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
    await runtime.account.logout();
    expect(await runtime.account.status()).toMatchObject({ connected: false, secretStore: null });
    expect(await runtime.vault.hasAccount()).toBe(false);
  });

  it('reports a corrupted vault as needing sign-in instead of crashing', async () => {
    const { runtime } = await testRuntime();
    await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
    await writeFile(runtime.paths.accountFile, 'v1.garbage.garbage.garbage');
    const fresh = new AccountVault(runtime.paths, new SettingsStore(runtime.paths, { GARMIN_MCP_SECRET_STORE: 'file' }));
    await expect(fresh.load()).rejects.toMatchObject({ code: 'corrupt' });
    expect(await runtime.account.status()).toMatchObject({ needsReauth: true });
  });

  it('refreshes an expiring token automatically before calling Garmin', async () => {
    const { runtime } = await testRuntime();
    await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
    const stored = await runtime.vault.load();
    if (!stored) throw new Error('missing account');
    await runtime.vault.save({ ...stored, tokens: { ...stored.tokens, expiresAt: Math.floor(Date.now() / 1000) + 30 } });
    const before = fake.state.refreshes;
    await runtime.client.getJson('/userprofile-service/socialProfile');
    expect(fake.state.refreshes).toBe(before + 1);
  });

  it('retries once after a 401 by refreshing, and serializes refreshes across processes', async () => {
    const { runtime, env } = await testRuntime();
    await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
    const before = fake.state.refreshes;
    fake.state.failNextApiWith401 = 1;
    await runtime.client.getJson('/userprofile-service/socialProfile');
    expect(fake.state.refreshes).toBe(before + 1);

    // Two independent clients (as two AI apps would run) see an expiring token at once.
    const stored = await runtime.vault.load();
    if (!stored) throw new Error('missing account');
    await runtime.vault.save({ ...stored, tokens: { ...stored.tokens, expiresAt: Math.floor(Date.now() / 1000) + 10 } });
    const makeClient = () => {
      const settings = new SettingsStore(runtime.paths, env);
      return new GarminClient(runtime.paths, new AccountVault(runtime.paths, settings, env));
    };
    const start = fake.state.refreshes;
    await Promise.all([makeClient().getJson('/userprofile-service/socialProfile'), makeClient().getJson('/userprofile-service/socialProfile'), makeClient().getJson('/userprofile-service/socialProfile')]);
    expect(fake.state.refreshes).toBe(start + 1);
  });

  it('marks the account as needing sign-in when Garmin revokes the refresh token, without deleting it', async () => {
    const { runtime } = await testRuntime();
    await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
    const stored = await runtime.vault.load();
    if (!stored) throw new Error('missing account');
    fake.state.revokedRefresh.add(stored.tokens.refreshToken);
    await runtime.vault.save({ ...stored, tokens: { ...stored.tokens, expiresAt: Math.floor(Date.now() / 1000) + 5 } });
    await expect(runtime.client.getJson('/userprofile-service/socialProfile')).rejects.toMatchObject({ code: 'reauth_required' });
    const status = await runtime.account.status();
    expect(status).toMatchObject({ connected: true, needsReauth: true });
    await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
    expect(await runtime.account.status()).toMatchObject({ needsReauth: false });
  });
});
