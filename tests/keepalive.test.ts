import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GarminClient } from '../src/garmin/client.js';
import { AccountVault } from '../src/garmin/vault.js';
import { SettingsStore } from '../src/settings.js';
import { maybeRegisterBackgroundAgent, type Launcher } from '../src/update/background.js';
import { fakeGarmin, testRuntime, useFakeOrigin, type FakeGarmin } from './helpers/runtime.js';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let fake: FakeGarmin;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

beforeAll(async () => {
  fake = fakeGarmin();
  useFakeOrigin(await fake.listen());
});
afterAll(async () => { await fake.close(); });

async function signedIn() {
  const { runtime } = await testRuntime();
  await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
  const stored = await runtime.vault.load();
  if (!stored) throw new Error('missing account');
  return { runtime, stored };
}

describe('keep-alive (background agent)', () => {
  it('does nothing when signed out', async () => {
    const { runtime } = await testRuntime();
    expect(await runtime.client.keepAlive()).toBe('not-signed-in');
  });

  it('leaves a fresh session alone', async () => {
    const { runtime, stored } = await signedIn();
    const now = Date.now();
    await runtime.vault.save({ ...stored, savedAt: new Date(now).toISOString(), tokens: { ...stored.tokens, expiresAt: Math.floor((now + 20 * HOUR) / 1000), refreshExpiresAt: Math.floor((now + 29 * DAY) / 1000) } });
    const before = fake.state.refreshes;
    expect(await runtime.client.keepAlive(now)).toBe('fresh');
    expect(fake.state.refreshes).toBe(before);
  });

  it('refreshes before the access token runs out, so remote requests never wait', async () => {
    const { runtime, stored } = await signedIn();
    const now = Date.now();
    await runtime.vault.save({ ...stored, tokens: { ...stored.tokens, expiresAt: Math.floor((now + 2 * HOUR) / 1000), refreshExpiresAt: Math.floor((now + 29 * DAY) / 1000) } });
    const before = fake.state.refreshes;
    expect(await runtime.client.keepAlive(now)).toBe('refreshed');
    expect(fake.state.refreshes).toBe(before + 1);
    const after = await runtime.vault.load();
    expect(after?.tokens.refreshToken).not.toBe(stored.tokens.refreshToken);
    expect(await runtime.account.status()).toMatchObject({ connected: true, needsReauth: false });
  });

  it('rotates the refresh token long before it could lapse, even with a valid access token', async () => {
    const { runtime, stored } = await signedIn();
    const now = Date.now();
    await runtime.vault.save({ ...stored, tokens: { ...stored.tokens, expiresAt: Math.floor((now + 20 * HOUR) / 1000), refreshExpiresAt: Math.floor((now + 12 * DAY) / 1000) } });
    expect(await runtime.client.keepAlive(now)).toBe('refreshed');
  });

  it('refreshes only once when the agent and an AI app refresh at the same time', async () => {
    const { runtime, stored, } = await signedIn();
    const now = Date.now();
    await runtime.vault.save({ ...stored, tokens: { ...stored.tokens, expiresAt: Math.floor((now + HOUR) / 1000) } });
    const other = new GarminClient(runtime.paths, new AccountVault(runtime.paths, new SettingsStore(runtime.paths, { GARMIN_MCP_SECRET_STORE: 'file' })));
    const before = fake.state.refreshes;
    const results = await Promise.all([runtime.client.keepAlive(now), other.keepAlive(now), runtime.client.getJson('/userprofile-service/socialProfile')]);
    expect(results[0]).toBe('refreshed');
    expect(fake.state.refreshes).toBe(before + 1);
    expect(await runtime.account.status()).toMatchObject({ needsReauth: false });
  });

  it('never signs anyone out when Garmin is unreachable', async () => {
    const { runtime, stored } = await signedIn();
    await runtime.vault.save({ ...stored, tokens: { ...stored.tokens, expiresAt: Math.floor((Date.now() + HOUR) / 1000) } });
    const origin = process.env.GARMIN_MCP_TEST_ORIGIN as string;
    useFakeOrigin('http://127.0.0.1:9'); // nothing listens there: like a laptop waking up offline
    try {
      await expect(runtime.client.keepAlive()).rejects.toMatchObject({ code: 'network' });
    } finally {
      useFakeOrigin(origin);
    }
    expect(await runtime.account.status()).toMatchObject({ connected: true, needsReauth: false });
    expect(await runtime.client.keepAlive()).toBe('refreshed');
  });

  it('does not report a sign-out when one endpoint refuses a freshly renewed token', async () => {
    const { runtime } = await signedIn();
    fake.state.failNextApiWith401 = 2;
    await expect(runtime.client.getJson('/userprofile-service/socialProfile')).rejects.toMatchObject({ status: 401, code: 'forbidden' });
    expect(await runtime.account.status()).toMatchObject({ connected: true, needsReauth: false });
  });

  it('clears a stale "sign in again" flag as soon as Garmin answers normally', async () => {
    const { runtime } = await signedIn();
    await runtime.vault.markNeedsReauth('old outage');
    expect(await runtime.account.status()).toMatchObject({ needsReauth: true });
    await runtime.client.getJson('/userprofile-service/socialProfile');
    expect(await runtime.account.status()).toMatchObject({ needsReauth: false });
  });

  it('reads a new sign-in made by another process after a sign-out (fresh key)', async () => {
    const { runtime } = await signedIn();
    const longRunning = new AccountVault(runtime.paths, new SettingsStore(runtime.paths, { GARMIN_MCP_SECRET_STORE: 'file' }), { GARMIN_MCP_SECRET_STORE: 'file' });
    expect(await longRunning.load()).not.toBeNull();
    await runtime.account.logout();
    await runtime.account.loginWithTicket('ST-0424242-fakeTicket-cas', 'global');
    expect((await longRunning.load())?.subject).toBeTruthy();
  });
});

describe('background agent registration', () => {
  async function fakeMacEngine(): Promise<string> {
    const bundle = join(await mkdtemp(join(tmpdir(), 'gcm-agent-')), 'Garmin Connect MCP.app');
    await mkdir(join(bundle, 'Contents', 'MacOS'), { recursive: true });
    await writeFile(join(bundle, 'Contents', 'Info.plist'), '<plist><dict><key>CFBundleShortVersionString</key><string>1.0.0</string></dict></plist>');
    return join(bundle, 'Contents', 'MacOS', 'garmin-connect-mcp');
  }

  it('asks the app to register the agent invisibly, once per version', async () => {
    const { runtime } = await testRuntime();
    const execPath = await fakeMacEngine();
    const launched: Launcher[] = [];
    const options = { env: {}, installKind: 'macos-app' as const, execPath, agentLoaded: () => false, launch: (launcher: Launcher) => launched.push(launcher) };
    expect(await maybeRegisterBackgroundAgent(runtime.paths, options)).toBe('started');
    expect(launched[0]?.args).toEqual(['-n', '-g', '-j', '-a', join(execPath, '..', '..', '..'), '--args', '--register-background-agent']);
    expect(await maybeRegisterBackgroundAgent(runtime.paths, options)).toBe('already-attempted');
    expect(await maybeRegisterBackgroundAgent(runtime.paths, { ...options, agentLoaded: () => true })).toBe('running');
    expect(await maybeRegisterBackgroundAgent(runtime.paths, { ...options, env: { GARMIN_MCP_BACKGROUND_AGENT: '0' } })).toBe('disabled');
    expect(await maybeRegisterBackgroundAgent(runtime.paths, { ...options, installKind: 'deb' })).toBe('unsupported');
    expect(launched).toHaveLength(1);
  });
});
